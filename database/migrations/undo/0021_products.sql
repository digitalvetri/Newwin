-- Undo of 0021. Products go back to the policies and lists they had. "Guarantor needed" is unset again; document charges and business loans'
-- missing details are lost; customers, loans, schedules, payments and balances stay as they are.
INSERT INTO permissions (code, description, is_sensitive) VALUES ('policy.manage', 'Interest rules behind the products', true) ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permissions (role_id, permission_code) SELECT id, 'policy.manage' FROM roles WHERE base_role = 'ADMIN' ON CONFLICT DO NOTHING;
UPDATE loan_applications a SET interest_policy_id = NULL WHERE a.status NOT IN ('approved','rejected');
UPDATE loan_products p SET default_interest_policy_id = o.replaces_policy_id
  FROM interest_policies o WHERE o.id = p.default_interest_policy_id AND o.replaces_policy_id IS NOT NULL;
-- Terms made here that no loan, application or approval uses. The others stay: a loan needs them.
ALTER TABLE interest_policies DISABLE TRIGGER trg_interest_policy_guard;
DELETE FROM interest_policies o WHERE o.replaces_policy_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM loan_terms t WHERE t.interest_policy_id = o.id)
   AND NOT EXISTS (SELECT 1 FROM loan_applications a WHERE a.interest_policy_id = o.id)
   AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.interest_policy_id = o.id)
   AND NOT EXISTS (SELECT 1 FROM loan_products p WHERE p.default_interest_policy_id = o.id);
ALTER TABLE interest_policies ENABLE TRIGGER trg_interest_policy_guard;
DELETE FROM loan_product_options WHERE option_set = 'product';
ALTER TABLE loan_product_options DROP CONSTRAINT loan_product_options_option_set_check;
ALTER TABLE loan_product_options ADD CONSTRAINT loan_product_options_option_set_check CHECK (option_set IN ('crm_requested','legacy_form'));
COMMENT ON TABLE loan_product_options IS 'Selectable amounts and tenures. The two supplied amount lists stay separate through option_set.';
UPDATE businesses SET ownership_type = coalesce(ownership_type, 'Not given'), activity = coalesce(activity, 'Not given') WHERE ownership_type IS NULL OR activity IS NULL;
ALTER TABLE businesses ALTER COLUMN ownership_type SET NOT NULL, ALTER COLUMN activity SET NOT NULL;
COMMENT ON COLUMN loan_applications.interest_policy_id IS NULL;
COMMENT ON COLUMN loan_applications.tenure_weeks IS NULL;
COMMENT ON COLUMN loan_terms.tenure_weeks IS NULL;
ALTER TABLE loan_terms DROP COLUMN document_charge;
ALTER TABLE interest_policies DROP COLUMN replaces_policy_id, DROP COLUMN document_charge;
COMMENT ON TABLE interest_policies IS 'Versioned calculation policy. No rates are seeded. Approval needs a signed company document.';
ALTER TABLE loan_products
  ADD COLUMN repayment_frequency text NOT NULL DEFAULT 'weekly' CHECK (repayment_frequency IN ('weekly')),
  ADD COLUMN guarantor_required boolean,
  ADD COLUMN allocation_must_match_total boolean NOT NULL DEFAULT true;
