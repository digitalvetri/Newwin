-- Undo of 0020. Second IDs other than PAN and voter ID, statements, paid checks, pins, co-borrowers and
-- branch moves are lost; customers, loans, payments and balances stay as they are.
DROP VIEW v_customer_ready;
ALTER TABLE application_members DROP COLUMN repayment_check, DROP COLUMN co_borrower_id;
DROP TABLE co_borrowers, house_pins, paid_checks, bank_statements, id_cards;
ALTER TABLE customer_addresses DROP COLUMN same_as_aadhaar;
ALTER TABLE income_assessments DROP COLUMN household_monthly_income;
ALTER TABLE family_members DROP COLUMN monthly_income, DROP COLUMN work_place;
ALTER TABLE credit_reports DROP COLUMN late_loan_count;
DELETE FROM role_permissions p USING roles r WHERE r.id = p.role_id AND p.permission_code = 'credit_report.view' AND r.base_role <> 'ADMIN'
   AND NOT EXISTS (SELECT 1 FROM role_permissions q WHERE q.role_id = p.role_id AND q.permission_code = 'approval.decide');
-- An encrypted file cannot be opened by the older app.
UPDATE files SET deleted_at = now() WHERE is_encrypted AND deleted_at IS NULL;
ALTER TABLE files DROP COLUMN is_encrypted;
-- The older app asks for a PAN with every product that has its own code (New Win's three had no checks set).
UPDATE loan_products SET required_verifications = array_append(required_verifications, 'pan') WHERE code NOT IN ('GROUP','INDIVIDUAL','BUSINESS');
ALTER TABLE loan_products DROP COLUMN pan_needed;
DELETE FROM customer_documents WHERE document_type IN ('driving_licence','ration_card','passport');
ALTER TABLE customer_documents DROP COLUMN name, DROP CONSTRAINT customer_documents_document_type_check;
ALTER TABLE customer_documents ADD CONSTRAINT customer_documents_document_type_check CHECK (document_type IN ('aadhaar_front','aadhaar_back','pan','voter_id_front','voter_id_back','other'));
UPDATE customer_identifiers SET id_type = 'other' WHERE id_type IN ('driving_licence','ration_card','passport');
ALTER TABLE customer_identifiers DROP CONSTRAINT customer_identifiers_id_type_check;
ALTER TABLE customer_identifiers ADD CONSTRAINT customer_identifiers_id_type_check CHECK (id_type IN ('aadhaar','pan','voter_id','other'));
DROP FUNCTION loan_branch_at(uuid, timestamptz);
DROP TABLE loan_branch_moves;
DROP INDEX ix_customers_code_no;
-- Back to six digits. A number already given is never given again.
UPDATE number_sequences SET pad_length = 6, last_value = coalesce((SELECT max((substring(customer_code FROM '^NWC-0*(\d{1,12})$'))::bigint) FROM customers), 0) WHERE scope = 'customer';
COMMENT ON COLUMN customers.photo_file_id IS NULL;
ALTER TABLE customers DROP COLUMN extra_mobiles, DROP COLUMN mobile_matches_aadhaar, DROP COLUMN aadhaar_fields, DROP COLUMN aadhaar_photo_file_id;
COMMENT ON COLUMN walk_ins.pan_enc IS NULL;
-- A walk-in taken with a scan only has no picture to keep; one without a center gets a center of its branch.
DELETE FROM walk_in_documents WHERE document_type = 'aadhaar_scan';
ALTER TABLE walk_in_documents DROP CONSTRAINT walk_in_documents_scan, DROP CONSTRAINT walk_in_documents_scan_genuine, DROP CONSTRAINT walk_in_documents_document_type_check;
ALTER TABLE walk_in_documents ADD CONSTRAINT walk_in_documents_document_type_check CHECK (document_type IN ('aadhaar_front','aadhaar_back','aadhaar_pdf_page'));
ALTER TABLE walk_in_documents ALTER COLUMN file_id SET NOT NULL;
ALTER TABLE walk_ins DROP COLUMN mobile_matches_aadhaar, DROP COLUMN aadhaar_fields;
UPDATE walk_ins w SET center_id = (SELECT id FROM centers c WHERE c.branch_id = w.branch_id ORDER BY created_at LIMIT 1) WHERE center_id IS NULL;
ALTER TABLE walk_ins ALTER COLUMN center_id SET NOT NULL;
