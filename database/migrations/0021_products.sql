-- NEWWIN_FINAL C-14 and C-26: loan products made simple. Weekly, every 2 weeks and monthly; a document
-- charge beside the processing charge; due dates one day earlier for a holiday; business loans.
-- Undo: database/migrations/undo/0021_products.sql.

-- How a loan is paid is its policy's periods_per_year: 52 weekly, 26 every 2 weeks, 12 monthly.
-- A product keeps no copy of it, so the two can never disagree. A co-borrower is always asked (C-08) and
-- the group total is worked out from the members (C-21), so those two settings go as well.
ALTER TABLE loan_products DROP COLUMN repayment_frequency, DROP COLUMN guarantor_required, DROP COLUMN allocation_must_match_total;
ALTER TABLE interest_policies
  ADD COLUMN document_charge numeric(14,2) NOT NULL DEFAULT 0 CHECK (document_charge >= 0),
  ADD COLUMN replaces_policy_id uuid REFERENCES interest_policies(id);
COMMENT ON TABLE interest_policies IS 'The rate, way of paying, charges and rounding behind each product. Saving a product writes a new version; a version never changes.';
COMMENT ON COLUMN interest_policies.replaces_policy_id IS 'Set only by migration 0021: the policy this one was made from.';
ALTER TABLE loan_terms ADD COLUMN document_charge numeric(14,2) NOT NULL DEFAULT 0 CHECK (document_charge >= 0);
COMMENT ON COLUMN loan_terms.tenure_weeks IS 'How many payments: weeks when weekly, months when monthly (periods_per_year says which).';
COMMENT ON COLUMN loan_applications.tenure_weeks IS 'How many payments: weeks when weekly, months when monthly (the policy''s periods_per_year says which).';
COMMENT ON COLUMN loan_applications.interest_policy_id IS 'The product''s terms as they were when the application was submitted. A later change of the product does not reach it.';

-- C-14: a business loan asks only the name, the kind and the address.
ALTER TABLE businesses ALTER COLUMN ownership_type DROP NOT NULL, ALTER COLUMN activity DROP NOT NULL;

-- One list of amounts for one person, and one list of counts. A group product uses its "paper form" amounts.
-- The old lists stay as they are, unused, so this can be undone exactly.
ALTER TABLE loan_product_options DROP CONSTRAINT loan_product_options_option_set_check;
ALTER TABLE loan_product_options ADD CONSTRAINT loan_product_options_option_set_check CHECK (option_set IN ('product','crm_requested','legacy_form'));
COMMENT ON TABLE loan_product_options IS 'Amounts for one person and numbers of payments (option_type tenure_weeks). Only option_set "product" is used; the other two are the lists before NEWWIN_FINAL C-14.';
INSERT INTO loan_product_options (product_id, option_set, option_type, value, is_active)
SELECT o.product_id, 'product', o.option_type, o.value, true
  FROM loan_product_options o JOIN loan_products p ON p.id = o.product_id
 WHERE o.is_active AND (
   (o.option_type = 'tenure_weeks' AND o.option_set = 'crm_requested')
   OR (o.option_type = 'amount' AND o.option_set = CASE
         WHEN p.loan_type = 'group' AND EXISTS (SELECT 1 FROM loan_product_options x WHERE x.product_id = p.id AND x.option_set = 'legacy_form' AND x.option_type = 'amount' AND x.is_active)
         THEN 'legacy_form' ELSE 'crm_requested' END));

-- Each product gets its own terms with the same rate and way of paying. New loans only: instalments are
-- rounded down to a whole rupee (the last takes the rest), a due date on a holiday goes one day earlier,
-- and no charge is cut from the loan. Loans already approved keep the policy they were approved on.
-- A product on reducing interest or a percentage fee has no place in the new form: the Admin saves it again first.
WITH made AS (
  INSERT INTO interest_policies (code, version, method, annual_rate_pct, periods_per_year, processing_fee_type, processing_fee_value, processing_fee_collection,
                                 allocation_order, rounding_unit, rounding_mode, holiday_rule, status, approved_by, effective_from, created_by, replaces_policy_id)
  SELECT c.code, coalesce((SELECT max(version) FROM interest_policies x WHERE x.code = c.code), 0) + 1, 'flat', o.annual_rate_pct, o.periods_per_year,
         o.processing_fee_type, o.processing_fee_value, CASE WHEN o.processing_fee_type = 'fixed' THEN 'paid_separately' END,
         o.allocation_order, 1.00, 'down', 'previous_working_day', 'approved', o.approved_by, o.effective_from, o.created_by, o.id
    FROM loan_products p
    JOIN interest_policies o ON o.id = p.default_interest_policy_id
    CROSS JOIN LATERAL (SELECT CASE WHEN o.code LIKE 'DUMMY%' AND p.code NOT LIKE 'DUMMY%' THEN 'DUMMY-TERMS-' || p.code ELSE p.code END AS code) c
   WHERE o.status = 'approved' AND o.method = 'flat' AND o.periods_per_year IN (52, 26, 12) AND o.processing_fee_type IN ('none','fixed')
  RETURNING id, code, replaces_policy_id)
UPDATE loan_products p SET default_interest_policy_id = m.id
  FROM made m WHERE m.replaces_policy_id = p.default_interest_policy_id AND m.code IN (p.code, 'DUMMY-TERMS-' || p.code);

-- Applications already sent keep their own copy of the terms from now on.
UPDATE loan_applications a SET interest_policy_id = p.default_interest_policy_id
  FROM loan_products p WHERE p.id = a.product_id AND a.interest_policy_id IS NULL AND a.status NOT IN ('draft','approved','rejected');

-- The interest policies page and its permission are gone.
DELETE FROM role_permissions WHERE permission_code = 'policy.manage';
DELETE FROM permissions WHERE code = 'policy.manage';
