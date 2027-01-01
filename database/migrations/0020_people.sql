-- NEWWIN_FINAL C-04 to C-08: Aadhaar by scan, second ID, bank statement, paid checks counted once,
-- customer number from 1001, branch moves, the registration form in five parts.
-- Undo: database/migrations/undo/0020_people.sql.

-- ----- C-04 walk-ins: only the branch is chosen; a scan needs no picture -----
ALTER TABLE walk_ins ALTER COLUMN center_id DROP NOT NULL;
ALTER TABLE walk_ins
  ADD COLUMN aadhaar_fields text[] NOT NULL DEFAULT '{}',
  ADD COLUMN mobile_matches_aadhaar boolean;
COMMENT ON COLUMN walk_ins.aadhaar_fields IS 'Names of the fields that came from a QR signed by UIDAI. They cannot be typed over; never the values.';
COMMENT ON COLUMN walk_ins.mobile_matches_aadhaar IS 'The typed mobile against the coded one in the QR. NULL: the QR has none.';
ALTER TABLE walk_in_documents ALTER COLUMN file_id DROP NOT NULL;
ALTER TABLE walk_in_documents DROP CONSTRAINT walk_in_documents_document_type_check;
ALTER TABLE walk_in_documents ADD CONSTRAINT walk_in_documents_document_type_check
  CHECK (document_type IN ('aadhaar_front','aadhaar_back','aadhaar_pdf_page','aadhaar_scan'));
ALTER TABLE walk_in_documents ADD CONSTRAINT walk_in_documents_scan CHECK ((document_type = 'aadhaar_scan') = (file_id IS NULL));
ALTER TABLE walk_in_documents ADD CONSTRAINT walk_in_documents_scan_genuine CHECK (document_type <> 'aadhaar_scan' OR qr_status = 'genuine');

-- ----- C-07, C-08 customers -----
ALTER TABLE customers
  ADD COLUMN aadhaar_photo_file_id uuid REFERENCES files(id),
  ADD COLUMN aadhaar_fields text[] NOT NULL DEFAULT '{}',
  ADD COLUMN mobile_matches_aadhaar boolean,
  ADD COLUMN extra_mobiles text[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN customers.photo_file_id IS 'The photo shown for the person: the newest one taken. The one from the Aadhaar is kept in aadhaar_photo_file_id.';
UPDATE customers c SET aadhaar_photo_file_id = d.photo_file_id
  FROM walk_ins w, LATERAL (SELECT photo_file_id FROM walk_in_documents WHERE walk_in_id = w.id AND photo_file_id IS NOT NULL ORDER BY uploaded_at DESC LIMIT 1) d
 WHERE w.customer_id = c.id;
UPDATE customers c SET aadhaar_fields = ARRAY['full_name','date_of_birth','gender'] || CASE WHEN w.father_name IS NOT NULL AND w.father_name = c.father_name THEN ARRAY['father_name'] ELSE '{}' END || CASE WHEN w.spouse_name IS NOT NULL AND w.spouse_name = c.spouse_name THEN ARRAY['spouse_name'] ELSE '{}' END
  FROM walk_ins w WHERE w.customer_id = c.id AND w.full_name = c.full_name AND w.date_of_birth = c.date_of_birth
   AND (SELECT v.status = 'verified' AND v.method = 'offline_qr' FROM verifications v WHERE v.customer_id = c.id AND v.verification_type = 'aadhaar' ORDER BY v.created_at DESC LIMIT 1);

-- C-06: the next customer is NWC-1001, or the next number when more exist. No ID that exists changes.
UPDATE number_sequences SET last_value = greatest(last_value, 1000), pad_length = 4 WHERE scope = 'customer';
CREATE INDEX ix_customers_code_no ON customers (((substring(customer_code FROM '^NWC-0*(\d{1,12})$'))::bigint));

-- C-07: a customer moved to another branch. Past collections stay with the branch that collected them.
CREATE TABLE loan_branch_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id),
  from_branch_id uuid NOT NULL REFERENCES branches(id),
  to_branch_id uuid NOT NULL REFERENCES branches(id),
  moved_at timestamptz NOT NULL DEFAULT now(),
  moved_by uuid NOT NULL REFERENCES users(id),
  reason text NOT NULL CHECK (length(btrim(reason)) >= 5),
  CHECK (from_branch_id <> to_branch_id)
);
CREATE INDEX ix_loan_branch_moves ON loan_branch_moves (loan_id, moved_at);
CREATE TRIGGER trg_loan_branch_moves_append_only BEFORE UPDATE OR DELETE ON loan_branch_moves FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE FUNCTION loan_branch_at(p_loan uuid, p_at timestamptz) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT m.from_branch_id FROM loan_branch_moves m WHERE m.loan_id = p_loan AND m.moved_at > p_at ORDER BY m.moved_at LIMIT 1),
                  (SELECT l.branch_id FROM loans l WHERE l.id = p_loan))
$$;
COMMENT ON FUNCTION loan_branch_at IS 'The branch a loan belonged to at a moment, so money collected before a move stays with the branch that collected it.';

-- ----- C-05 second ID -----
ALTER TABLE customer_identifiers DROP CONSTRAINT customer_identifiers_id_type_check;
ALTER TABLE customer_identifiers ADD CONSTRAINT customer_identifiers_id_type_check CHECK (id_type IN ('aadhaar','pan','voter_id','driving_licence','ration_card','passport','other'));
ALTER TABLE customer_documents DROP CONSTRAINT customer_documents_document_type_check;
ALTER TABLE customer_documents ADD CONSTRAINT customer_documents_document_type_check CHECK (document_type IN ('aadhaar_front','aadhaar_back','pan','voter_id_front','voter_id_back','driving_licence','ration_card','passport','other'));
ALTER TABLE customer_documents ADD COLUMN name text CHECK (length(btrim(name)) BETWEEN 1 AND 80);
COMMENT ON COLUMN customer_documents.name IS 'What an "Other" document is.';

CREATE TABLE id_cards (
  id uuid PRIMARY KEY,
  walk_in_id uuid REFERENCES walk_ins(id),
  customer_id uuid REFERENCES customers(id),
  id_type text NOT NULL CHECK (id_type IN ('pan','voter_id','driving_licence','ration_card','passport')),
  masked_value text NOT NULL,
  value_enc bytea NOT NULL,
  enc_aad text NOT NULL,
  blind_index bytea,
  name_on_card text,
  relative_name text,
  date_of_birth date,
  age_on_card smallint CHECK (age_on_card BETWEEN 0 AND 120),
  address text CHECK (address !~ '[0-9]{4}[ ]?[0-9]{4}[ ]?[0-9]{4}'),
  valid_until date,
  family jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(family) = 'array' AND family::text !~ '[0-9]{4}[ ]?[0-9]{4}[ ]?[0-9]{4}'),
  file_id uuid REFERENCES files(id),
  read_from_photo boolean NOT NULL DEFAULT false,
  name_match boolean,
  dob_match boolean,
  is_current boolean NOT NULL DEFAULT true,
  added_by uuid NOT NULL REFERENCES users(id),
  added_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT id_card_has_subject CHECK (walk_in_id IS NOT NULL OR customer_id IS NOT NULL)
);
CREATE UNIQUE INDEX ux_id_card_walk_in ON id_cards (walk_in_id, id_type) WHERE is_current AND walk_in_id IS NOT NULL;
CREATE UNIQUE INDEX ux_id_card_customer ON id_cards (customer_id, id_type) WHERE is_current AND customer_id IS NOT NULL;
COMMENT ON TABLE id_cards IS 'A second ID (C-05): the number encrypted, the rest as read from the card or typed. Read from a card is not the same as verified.';
COMMENT ON COLUMN id_cards.name_match IS 'Against the Aadhaar. NULL: the card shows no name.';
INSERT INTO id_cards (id, walk_in_id, id_type, masked_value, value_enc, enc_aad, file_id, added_by, added_at)
SELECT gen_random_uuid(), id, 'pan', pan_masked, pan_enc, 'walk_in:pan:' || id, pan_file_id, created_by, updated_at FROM walk_ins WHERE pan_enc IS NOT NULL AND status <> 'converted';
COMMENT ON COLUMN walk_ins.pan_enc IS 'Before 0020. The PAN is in id_cards now; kept only so 0020 can be undone.';

-- A PAN is no longer asked for before every loan: any accepted ID will do. "PAN needed" is a choice for each product.
ALTER TABLE loan_products ADD COLUMN pan_needed boolean NOT NULL DEFAULT false;
UPDATE loan_products SET required_verifications = array_remove(array_remove(required_verifications, 'pan'), 'credit_bureau');

-- ----- C-05 files kept encrypted, bank statement, paid checks -----
ALTER TABLE files ADD COLUMN is_encrypted boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN files.is_encrypted IS 'The bytes on disk are encrypted with the field key (statements, credit reports, ID pictures from 0020 on).';

CREATE TABLE bank_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  walk_in_id uuid REFERENCES walk_ins(id),
  customer_id uuid REFERENCES customers(id),
  file_id uuid NOT NULL REFERENCES files(id),
  status text NOT NULL CHECK (status IN ('read','changed','unreadable')),
  problems text[] NOT NULL DEFAULT '{}',
  holder_name text,
  name_match boolean,
  period_from date,
  period_to date,
  months_covered smallint CHECK (months_covered >= 0),
  months jsonb NOT NULL DEFAULT '[]',
  average_money_in numeric(14,2),
  average_balance numeric(14,2),
  lowest_balance numeric(14,2),
  bounced smallint,
  bounced_recent smallint,
  loan_payments_monthly numeric(14,2),
  large_cash_deposits jsonb NOT NULL DEFAULT '[]',
  entries_read integer,
  is_current boolean NOT NULL DEFAULT true,
  added_by uuid NOT NULL REFERENCES users(id),
  added_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  review_remarks text,
  CONSTRAINT bank_statement_has_subject CHECK (walk_in_id IS NOT NULL OR customer_id IS NOT NULL),
  CONSTRAINT bank_statement_figures CHECK (status = 'unreadable' OR (months_covered IS NOT NULL AND average_money_in IS NOT NULL AND bounced IS NOT NULL)),
  CONSTRAINT bank_statement_review CHECK ((reviewed_by IS NULL) = (reviewed_at IS NULL))
);
CREATE UNIQUE INDEX ux_bank_statement_walk_in ON bank_statements (walk_in_id) WHERE is_current AND walk_in_id IS NOT NULL;
CREATE UNIQUE INDEX ux_bank_statement_customer ON bank_statements (customer_id) WHERE is_current AND customer_id IS NOT NULL;
COMMENT ON TABLE bank_statements IS 'Figures worked out from a statement on New Win''s own server. The PDF is stored encrypted; its password and its single entries never are.';

-- The Admin and the managers open scores, reports and ID cards (C-05): whoever may see Verification, except the old field agent role.
INSERT INTO role_permissions (role_id, permission_code)
SELECT p.role_id, 'credit_report.view' FROM role_permissions p JOIN roles r ON r.id = p.role_id WHERE p.permission_code = 'verification.read' AND r.code <> 'FIELD_AGENT' ON CONFLICT DO NOTHING;
ALTER TABLE credit_reports ADD COLUMN late_loan_count integer CHECK (late_loan_count >= 0);
CREATE TABLE paid_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_key uuid NOT NULL UNIQUE,
  walk_in_id uuid REFERENCES walk_ins(id),
  customer_id uuid REFERENCES customers(id),
  kind text NOT NULL CHECK (kind IN ('credit_bureau')),
  provider text NOT NULL,
  is_mock boolean NOT NULL,
  price numeric(14,2) CHECK (price >= 0),
  status text NOT NULL DEFAULT 'started' CHECK (status IN ('started','done','failed')),
  charged boolean,
  message text,
  credit_report_id uuid REFERENCES credit_reports(id),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT paid_check_has_subject CHECK (walk_in_id IS NOT NULL OR customer_id IS NOT NULL)
);
CREATE INDEX ix_paid_checks_time ON paid_checks (requested_at DESC);
CREATE UNIQUE INDEX ux_paid_check_running_walk_in ON paid_checks (walk_in_id, kind) WHERE status = 'started' AND walk_in_id IS NOT NULL;
CREATE UNIQUE INDEX ux_paid_check_running_customer ON paid_checks (customer_id, kind) WHERE status = 'started' AND customer_id IS NOT NULL;
COMMENT ON TABLE paid_checks IS 'One row before each call to a provider that costs money, so one press can never pay twice. charged: NULL when the provider does not say.';

-- ----- C-08 family and income, address, co-borrower -----
ALTER TABLE family_members ADD COLUMN work_place text, ADD COLUMN monthly_income numeric(14,2) CHECK (monthly_income >= 0);
ALTER TABLE income_assessments ADD COLUMN household_monthly_income numeric(14,2) CHECK (household_monthly_income >= 0);
COMMENT ON COLUMN income_assessments.household_monthly_income IS 'Asked by the month from 0020 on; household_annual_income is this times 12. NULL on older rows.';
ALTER TABLE customer_addresses ADD COLUMN same_as_aadhaar boolean NOT NULL DEFAULT false;

CREATE TABLE house_pins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  latitude numeric(9,6) NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_m numeric(7,1),
  moved_by_hand boolean NOT NULL DEFAULT false,
  consent_id uuid NOT NULL REFERENCES consent_records(id),
  pinned_by uuid REFERENCES users(id),
  pinned_at timestamptz NOT NULL DEFAULT now(),
  is_current boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX ux_house_pin ON house_pins (customer_id) WHERE is_current;
INSERT INTO house_pins (customer_id, latitude, longitude, accuracy_m, consent_id, pinned_at)
SELECT customer_id, latitude, longitude, gps_accuracy_m, gps_consent_id, created_at FROM customer_addresses WHERE is_current AND address_type = 'present' AND latitude IS NOT NULL AND longitude IS NOT NULL;

CREATE TABLE co_borrowers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  full_name text NOT NULL CHECK (length(btrim(full_name)) >= 2),
  relationship text NOT NULL,
  age_at_capture smallint NOT NULL CHECK (age_at_capture BETWEEN 18 AND 120),
  phone text NOT NULL CHECK (phone ~ '^[6-9][0-9]{9}$'),
  agreed boolean NOT NULL CHECK (agreed),
  id_type text CHECK (id_type IN ('aadhaar','pan','voter_id','driving_licence','ration_card','passport')),
  id_file_id uuid REFERENCES files(id),
  signature_file_id uuid REFERENCES files(id),
  is_nominee boolean NOT NULL,
  is_current boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((id_type IS NULL) = (id_file_id IS NULL))
);
CREATE UNIQUE INDEX ux_co_borrower ON co_borrowers (customer_id) WHERE is_current;
COMMENT ON TABLE co_borrowers IS 'Shares the duty to repay (C-08). A nominee does not: nominees saved before were not turned into co-borrowers.';
ALTER TABLE application_members ADD COLUMN co_borrower_id uuid REFERENCES co_borrowers(id), ADD COLUMN repayment_check jsonb;
COMMENT ON COLUMN application_members.repayment_check IS 'The advice the approver saw (C-05): the result, its reasons and figures at the moment of the decision.';

-- What each customer still needs before a loan: one place for the list, the page, the dashboard and the application.
CREATE VIEW v_customer_ready AS
SELECT s.customer_id, s.parts_done, s.missing, cardinality(s.missing) = 0 AS is_ready FROM (
  SELECT c.id AS customer_id,
    array_remove(ARRAY[
      CASE WHEN p.personal AND p.photo AND p.consent THEN 'personal' END,
      CASE WHEN p.aadhaar AND p.second_id THEN 'documents' END,
      CASE WHEN p.address THEN 'address' END,
      CASE WHEN p.income THEN 'family' END,
      CASE WHEN p.co_borrower AND p.co_id AND p.co_sign THEN 'co_borrower' END], NULL) AS parts_done,
    array_remove(ARRAY[
      CASE WHEN NOT p.personal THEN 'personal' END,
      CASE WHEN NOT p.photo THEN 'photo' END,
      CASE WHEN NOT p.consent THEN 'consent' END,
      CASE WHEN NOT p.aadhaar THEN 'aadhaar' END,
      CASE WHEN NOT p.second_id THEN 'second_id' END,
      CASE WHEN NOT p.address THEN 'address' END,
      CASE WHEN NOT p.income THEN 'income' END,
      CASE WHEN NOT p.co_borrower THEN 'co_borrower' END,
      CASE WHEN p.co_borrower AND NOT p.co_id THEN 'co_borrower_id' END,
      CASE WHEN p.co_borrower AND NOT p.co_sign THEN 'co_borrower_signature' END], NULL) AS missing
  FROM customers c
  LEFT JOIN co_borrowers b ON b.customer_id = c.id AND b.is_current
  CROSS JOIN LATERAL (SELECT
    c.gender IS NOT NULL AND c.marital_status IS NOT NULL AND coalesce(btrim(c.occupation), '') <> '' AS personal,
    c.photo_file_id IS NOT NULL AS photo,
    EXISTS (SELECT 1 FROM consent_records r WHERE r.customer_id = c.id AND r.purpose = 'loan_processing' AND r.withdrawn_at IS NULL AND (r.expires_at IS NULL OR r.expires_at > now())) AS consent,
    coalesce((SELECT v.status = 'verified' AND (v.reviewed_by IS NOT NULL OR v.method = 'offline_qr') FROM verifications v WHERE v.customer_id = c.id AND v.verification_type = 'aadhaar' ORDER BY v.created_at DESC, v.id LIMIT 1), false)
      AND EXISTS (SELECT 1 FROM customer_identifiers i WHERE i.customer_id = c.id AND i.id_type = 'aadhaar' AND i.superseded_at IS NULL) AS aadhaar,
    EXISTS (SELECT 1 FROM customer_identifiers i JOIN customer_documents d ON d.customer_id = i.customer_id AND d.is_current AND d.document_type = CASE i.id_type WHEN 'voter_id' THEN 'voter_id_front' ELSE i.id_type END
             WHERE i.customer_id = c.id AND i.superseded_at IS NULL AND i.id_type IN ('pan','voter_id','driving_licence','ration_card','passport')) AS second_id,
    EXISTS (SELECT 1 FROM customer_addresses a WHERE a.customer_id = c.id AND a.is_current AND a.address_type = 'present' AND a.residence_years IS NOT NULL AND a.ownership_status IS NOT NULL) AS address,
    EXISTS (SELECT 1 FROM income_assessments n WHERE n.customer_id = c.id AND n.customer_monthly_income IS NOT NULL) AS income,
    b.id IS NOT NULL AS co_borrower,
    b.id_file_id IS NOT NULL AS co_id,
    b.signature_file_id IS NOT NULL AS co_sign) p
) s;
COMMENT ON VIEW v_customer_ready IS 'Ready for loan (C-08). parts_done and missing name the parts of the registration form.';

GRANT SELECT, INSERT ON loan_branch_moves TO newwin_app;
GRANT SELECT, INSERT, UPDATE ON id_cards, bank_statements, paid_checks, house_pins, co_borrowers TO newwin_app;
GRANT SELECT ON v_customer_ready TO newwin_app;
