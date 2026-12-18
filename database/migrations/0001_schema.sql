-- Migration 0001: §24.3 of docs/NEW_WIN_MICROFINANCE_CRM.md, copied verbatim (both SQL blocks).
-- Never edit after merging (§24.10). tests/spec-sync.test.ts checks it still matches the document.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ===== FILES =====
CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  storage_key text NOT NULL UNIQUE,
  original_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 char(64) NOT NULL,
  classification text NOT NULL CHECK (classification IN ('identity','credit','financial','photo','signed_document','generated_document','general')),
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending','clean','infected','failed')),
  uploaded_by uuid,
  drive_allowed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK (NOT drive_allowed OR classification IN ('generated_document','general'))
);
COMMENT ON TABLE files IS 'Metadata for every file on the office server disk. Bytes never live in the database or the frontend bundle.';
CREATE TABLE file_replicas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES files(id),
  provider text NOT NULL DEFAULT 'google_drive' CHECK (provider IN ('google_drive')),
  external_file_id text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','synced','failed')),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id, provider),
  CHECK (status <> 'synced' OR (external_file_id IS NOT NULL AND synced_at IS NOT NULL))
);
COMMENT ON TABLE file_replicas IS 'Readable copies in Google Drive. Only files marked drive_allowed may have one. The office copy is the original.';

-- ===== ORGANIZATION =====
CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name text NOT NULL,
  display_name text NOT NULL,
  entity_type text NOT NULL DEFAULT 'unconfirmed' CHECK (entity_type IN ('unconfirmed','nbfc_mfi','nbfc_other','section_8','trust','society','partnership','other')),
  is_lender boolean NOT NULL DEFAULT false,
  rbi_registration_no text,
  tn_mle_registration_no text,
  tn_mle_valid_until date,
  logo_file_id uuid REFERENCES files(id),
  grievance_contact jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE organizations IS 'Legal entities. More than one row is allowed so a foundation and a separate lender can be recorded correctly.';
CREATE TABLE branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code text NOT NULL,
  name text NOT NULL,
  city text NOT NULL,
  district text,
  address text,
  phone text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);
COMMENT ON TABLE branches IS 'Physical or administrative offices.';
CREATE TABLE centers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  code text NOT NULL,
  name text NOT NULL,
  meeting_place text,
  meeting_weekday smallint CHECK (meeting_weekday BETWEEN 1 AND 7),
  meeting_time time,
  latitude numeric(9,6),
  longitude numeric(9,6),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (branch_id, code)
);
COMMENT ON TABLE centers IS 'Local meeting or collection points under a branch.';

-- ===== USERS =====
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  full_name text NOT NULL,
  email citext UNIQUE,
  phone text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  mfa_secret_enc bytea,
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_recovery_hashes text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','locked','deactivated')),
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE users IS 'Login accounts for admins and field agents. Never hard-deleted.';
ALTER TABLE files ADD CONSTRAINT files_uploaded_by_fk FOREIGN KEY (uploaded_by) REFERENCES users(id);
CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  base_role text NOT NULL CHECK (base_role IN ('ADMIN','FIELD_AGENT')),
  is_system boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE roles IS 'ADMIN and FIELD_AGENT are seeded. Extra roles are named permission bundles built on one of the two.';
CREATE TABLE permissions (
  code text PRIMARY KEY,
  description text NOT NULL,
  is_sensitive boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE permissions IS 'Permission catalogue, seeded from code.';
CREATE TABLE role_permissions (
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code text NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (role_id, permission_code)
);
COMMENT ON TABLE role_permissions IS 'Which permissions each role grants.';
CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id),
  role_id uuid NOT NULL REFERENCES roles(id),
  granted_by uuid REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);
COMMENT ON TABLE user_roles IS 'Role grants per user.';
CREATE TABLE user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash char(64) NOT NULL UNIQUE,
  device_label text,
  ip_address inet,
  mfa_passed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
COMMENT ON TABLE user_sessions IS 'Server-side sessions, so access can be revoked immediately.';
CREATE INDEX ix_sessions_user_active ON user_sessions(user_id) WHERE revoked_at IS NULL;
CREATE TABLE auth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  purpose text NOT NULL CHECK (purpose IN ('invite','password_reset','mfa_challenge')),
  token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE auth_tokens IS 'Single-use tokens for invitations, password resets and MFA challenges. Only hashes are stored.';
CREATE TABLE agent_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  agent_code text NOT NULL UNIQUE,
  branch_id uuid NOT NULL REFERENCES branches(id),
  joined_on date,
  id_card_file_id uuid REFERENCES files(id),
  authorisation_letter_file_id uuid REFERENCES files(id),
  cash_limit numeric(14,2) CHECK (cash_limit >= 0),
  deactivated_at timestamptz,
  deactivation_reason text
);
COMMENT ON TABLE agent_profiles IS 'Field-agent details. cash_limit stays NULL until the company sets a policy.';
CREATE INDEX ix_agent_profiles_branch ON agent_profiles(branch_id);

-- ===== CUSTOMERS =====
CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_code text NOT NULL UNIQUE,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  center_id uuid REFERENCES centers(id),
  full_name text NOT NULL,
  full_name_ta text,
  photo_file_id uuid REFERENCES files(id),
  date_of_birth date NOT NULL,
  gender text CHECK (gender IN ('female','male','other','undisclosed')),
  marital_status text CHECK (marital_status IN ('married','divorced','widow','single')),
  father_name text,
  father_dob date,
  spouse_name text,
  spouse_dob date,
  occupation text,
  education text,
  primary_mobile text NOT NULL,
  alternate_mobile text,
  email citext,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','deceased','merged')),
  merged_into_id uuid REFERENCES customers(id),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'merged') = (merged_into_id IS NOT NULL)),
  CHECK (merged_into_id IS DISTINCT FROM id)
);
COMMENT ON TABLE customers IS 'One permanent row per person, whatever number of loans, groups or cycles they have. Age is calculated, never stored.';
CREATE INDEX ix_customers_branch_center ON customers(branch_id, center_id);
CREATE INDEX ix_customers_mobile ON customers(primary_mobile);
CREATE INDEX ix_customers_name_trgm ON customers USING gin (full_name gin_trgm_ops);
CREATE INDEX ix_customers_dob ON customers(date_of_birth);
CREATE TABLE customer_identifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  id_type text NOT NULL CHECK (id_type IN ('aadhaar','pan','voter_id','other')),
  masked_value text NOT NULL,
  value_enc bytea,
  blind_index bytea,
  key_version smallint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  superseded_at timestamptz,
  CHECK (id_type <> 'aadhaar' OR (value_enc IS NULL AND blind_index IS NULL AND masked_value ~ '^X{8}[0-9]{4}$'))
);
COMMENT ON TABLE customer_identifiers IS 'Identity numbers kept away from the profile. The CHECK physically blocks a full Aadhaar number, its ciphertext or its hash.';
CREATE UNIQUE INDEX ux_identifier_blind ON customer_identifiers(id_type, blind_index) WHERE blind_index IS NOT NULL AND superseded_at IS NULL;
CREATE INDEX ix_identifier_customer ON customer_identifiers(customer_id);
CREATE TABLE customer_demographics (
  customer_id uuid PRIMARY KEY REFERENCES customers(id),
  religion text,
  caste_category text CHECK (caste_category IN ('SC','ST','OBC','General')),
  legal_basis text NOT NULL,
  consent_id uuid NOT NULL,
  collected_by uuid NOT NULL REFERENCES users(id),
  collected_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE customer_demographics IS 'Religion and caste from the legacy form. Feature-flagged off; isolated so that no eligibility query can read it.';
CREATE TABLE customer_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  address_type text NOT NULL DEFAULT 'present' CHECK (address_type IN ('present','permanent')),
  door_number text,
  street text,
  area text,
  village text,
  city text NOT NULL,
  district text,
  state text NOT NULL DEFAULT 'Tamil Nadu',
  pin_code char(6) NOT NULL CHECK (pin_code ~ '^[1-9][0-9]{5}$'),
  landmark text,
  residence_years numeric(4,1) CHECK (residence_years >= 0),
  ownership_status text CHECK (ownership_status IN ('self_owned','rented','parental')),
  latitude numeric(9,6) CHECK (latitude BETWEEN -90 AND 90),
  longitude numeric(9,6) CHECK (longitude BETWEEN -180 AND 180),
  gps_accuracy_m numeric(7,1),
  gps_consent_id uuid,
  is_current boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (latitude IS NULL OR gps_consent_id IS NOT NULL)
);
COMMENT ON TABLE customer_addresses IS 'Address history. GPS cannot be stored without a linked consent.';
CREATE UNIQUE INDEX ux_address_current ON customer_addresses(customer_id, address_type) WHERE is_current;
CREATE INDEX ix_address_pin ON customer_addresses(pin_code);
CREATE TABLE nominees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  full_name text NOT NULL,
  relationship text NOT NULL,
  age_at_capture smallint CHECK (age_at_capture BETWEEN 0 AND 120),
  phone text,
  address text,
  is_current boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE nominees IS 'Nominee history per customer.';
CREATE INDEX ix_nominees_customer ON nominees(customer_id);
CREATE TABLE guarantors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  guarantor_customer_id uuid REFERENCES customers(id),
  full_name text NOT NULL,
  date_of_birth date,
  relationship text NOT NULL CHECK (relationship IN ('husband','son','daughter','other')),
  relationship_other text,
  phone text,
  address text,
  document_file_id uuid REFERENCES files(id),
  is_current boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (relationship <> 'other' OR relationship_other IS NOT NULL),
  CHECK (guarantor_customer_id IS DISTINCT FROM customer_id)
);
COMMENT ON TABLE guarantors IS 'Guarantors with the relationship options on the official form.';
CREATE INDEX ix_guarantors_customer ON guarantors(customer_id);
CREATE TABLE family_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  serial_no smallint NOT NULL CHECK (serial_no > 0),
  full_name text NOT NULL,
  age smallint CHECK (age BETWEEN 0 AND 120),
  relationship text NOT NULL,
  education text,
  occupation text,
  is_earning boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, serial_no)
);
COMMENT ON TABLE family_members IS 'Family table from the official form.';
CREATE TABLE customer_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  asset_type text NOT NULL CHECK (asset_type IN ('fridge','washing_machine','air_cooler','television','gas_cylinder','two_wheeler','auto_tempo','other_four_wheeler','land','shop','other_property')),
  size_sqft numeric(12,2) CHECK (size_sqft > 0),
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, asset_type)
);
COMMENT ON TABLE customer_assets IS 'Household assets and property from the official form.';
CREATE TABLE housing_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  pucca_tile_flooring boolean NOT NULL DEFAULT false,
  pucca_cement_flooring boolean NOT NULL DEFAULT false,
  patra_roof_wall boolean NOT NULL DEFAULT false,
  pucca_with_slab boolean NOT NULL DEFAULT false,
  toilet_available boolean,
  assessed_by uuid NOT NULL REFERENCES users(id),
  assessed_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE housing_assessments IS 'Housing checkboxes, one row per assessment date.';
CREATE INDEX ix_housing_customer ON housing_assessments(customer_id, assessed_at DESC);
CREATE TABLE income_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  area_type text NOT NULL CHECK (area_type IN ('rural','urban')),
  family_size smallint NOT NULL CHECK (family_size > 0),
  earning_members smallint NOT NULL CHECK (earning_members >= 0),
  dependent_members smallint NOT NULL CHECK (dependent_members >= 0),
  customer_monthly_income numeric(14,2) CHECK (customer_monthly_income >= 0),
  household_annual_income numeric(14,2) NOT NULL CHECK (household_annual_income >= 0),
  other_income_sources text,
  existing_loans jsonb NOT NULL DEFAULT '[]',
  existing_monthly_obligations numeric(14,2) NOT NULL DEFAULT 0 CHECK (existing_monthly_obligations >= 0),
  legacy_income_band text,
  evidence_notes text,
  assessed_by uuid NOT NULL REFERENCES users(id),
  assessed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (earning_members + dependent_members = family_size)
);
COMMENT ON TABLE income_assessments IS 'Household income and obligations at a point in time. legacy_income_band is informational only.';
CREATE INDEX ix_income_customer ON income_assessments(customer_id, assessed_at DESC);
CREATE TABLE customer_bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  account_holder_name text NOT NULL,
  account_number_enc bytea NOT NULL,
  account_last4 char(4) NOT NULL,
  bank_name text NOT NULL,
  branch_address text,
  ifsc char(11) NOT NULL CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  verification_status text NOT NULL DEFAULT 'not_submitted' CHECK (verification_status IN ('not_submitted','pending','processing','verified','failed','manual_review','rejected','expired')),
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz
);
COMMENT ON TABLE customer_bank_accounts IS 'Encrypted bank details. Lists show only the last four digits.';
CREATE UNIQUE INDEX ux_bank_primary ON customer_bank_accounts(customer_id) WHERE is_primary AND retired_at IS NULL;
CREATE TABLE consent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  purpose text NOT NULL CHECK (purpose IN ('loan_processing','aadhaar_verification','pan_verification','credit_bureau','location_capture','demographics','communications','third_party_sharing')),
  notice_version text NOT NULL,
  language text NOT NULL CHECK (language IN ('ta','en')),
  method text NOT NULL CHECK (method IN ('signature','thumb_impression','otp','in_app')),
  evidence_file_id uuid REFERENCES files(id),
  captured_by uuid NOT NULL REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  withdrawn_at timestamptz,
  withdrawal_reason text
);
COMMENT ON TABLE consent_records IS 'One row per purpose, so consent for one use never covers another.';
CREATE INDEX ix_consent_lookup ON consent_records(customer_id, purpose, granted_at DESC);
ALTER TABLE customer_demographics ADD CONSTRAINT demographics_consent_fk FOREIGN KEY (consent_id) REFERENCES consent_records(id);
ALTER TABLE customer_addresses ADD CONSTRAINT address_gps_consent_fk FOREIGN KEY (gps_consent_id) REFERENCES consent_records(id);
CREATE TABLE customer_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  document_type text NOT NULL CHECK (document_type IN ('aadhaar_front','aadhaar_back','pan','voter_id_front','voter_id_back','other')),
  file_id uuid NOT NULL REFERENCES files(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  is_current boolean NOT NULL DEFAULT true,
  is_masked boolean NOT NULL DEFAULT false,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, document_type, version),
  CHECK (document_type NOT IN ('aadhaar_front','aadhaar_back') OR is_masked)
);
COMMENT ON TABLE customer_documents IS 'Identity document images by version. Aadhaar images must be masked before the row can exist.';
CREATE UNIQUE INDEX ux_customer_document_current ON customer_documents(customer_id, document_type) WHERE is_current AND document_type <> 'other';

-- ===== GROUPS =====
CREATE TABLE groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_code text NOT NULL UNIQUE,
  name text NOT NULL,
  branch_id uuid NOT NULL REFERENCES branches(id),
  center_id uuid NOT NULL REFERENCES centers(id),
  photo_file_id uuid REFERENCES files(id),
  rc_no text,
  vc_no text,
  main_location text NOT NULL,
  formed_on date NOT NULL,
  status text NOT NULL DEFAULT 'forming' CHECK (status IN ('forming','active','inactive','dissolved')),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE groups IS 'JLG or group. rc_no and vc_no are free text until the company defines them.';
CREATE INDEX ix_groups_center ON groups(center_id);
CREATE TABLE group_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES groups(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  joined_on date NOT NULL,
  left_on date,
  leave_reason text,
  UNIQUE (id, group_id),
  CHECK (left_on IS NULL OR left_on >= joined_on)
);
COMMENT ON TABLE group_members IS 'Membership periods. Leaving closes the row; it is never deleted.';
CREATE UNIQUE INDEX ux_group_member_active ON group_members(group_id, customer_id) WHERE left_on IS NULL;
CREATE INDEX ix_group_member_customer ON group_members(customer_id);
CREATE TABLE group_leaders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES groups(id),
  group_member_id uuid NOT NULL,
  effective_from date NOT NULL,
  effective_to date,
  appointed_by uuid NOT NULL REFERENCES users(id),
  FOREIGN KEY (group_member_id, group_id) REFERENCES group_members(id, group_id),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
COMMENT ON TABLE group_leaders IS 'Leader history. The composite FK forces the leader to be a member of the same group.';
CREATE UNIQUE INDEX ux_group_leader_active ON group_leaders(group_id) WHERE effective_to IS NULL;
CREATE TABLE agent_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agent_profiles(user_id),
  center_id uuid REFERENCES centers(id),
  group_id uuid REFERENCES groups(id),
  customer_id uuid REFERENCES customers(id),
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to timestamptz,
  assigned_by uuid NOT NULL REFERENCES users(id),
  reason text,
  CHECK (num_nonnulls(center_id, group_id, customer_id) = 1)
);
COMMENT ON TABLE agent_assignments IS 'Who serves which center, group or customer, with full history. Drives agent data scope.';
CREATE UNIQUE INDEX ux_assign_group ON agent_assignments(group_id) WHERE effective_to IS NULL AND group_id IS NOT NULL;
CREATE UNIQUE INDEX ux_assign_customer ON agent_assignments(customer_id) WHERE effective_to IS NULL AND customer_id IS NOT NULL;
CREATE INDEX ix_assign_agent_active ON agent_assignments(agent_id) WHERE effective_to IS NULL;

-- ===== BUSINESS =====
CREATE TABLE businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  name text NOT NULL,
  business_type text NOT NULL CHECK (business_type IN ('grocery_shop','retail_shop','tailoring','manufacturing','food_business','service_business','other')),
  business_type_other text,
  owner_name text NOT NULL,
  ownership_type text NOT NULL,
  activity text NOT NULL,
  address text NOT NULL,
  pin_code char(6) CHECK (pin_code ~ '^[1-9][0-9]{5}$'),
  latitude numeric(9,6),
  longitude numeric(9,6),
  started_on date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (business_type <> 'other' OR business_type_other IS NOT NULL)
);
COMMENT ON TABLE businesses IS 'Business profile linked to its borrower.';
CREATE INDEX ix_businesses_customer ON businesses(customer_id);
CREATE TABLE business_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  document_type text NOT NULL CHECK (document_type IN ('photo','registration','licence','bank_statement','other')),
  document_number text,
  valid_until date,
  file_id uuid NOT NULL REFERENCES files(id),
  review_status text NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending','accepted','rejected')),
  reviewed_by uuid REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE business_documents IS 'Photos, registrations and licences for a business.';
CREATE INDEX ix_business_documents_business ON business_documents(business_id);
CREATE TABLE business_financial_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  monthly_revenue numeric(14,2) NOT NULL CHECK (monthly_revenue >= 0),
  monthly_expenses numeric(14,2) NOT NULL CHECK (monthly_expenses >= 0),
  estimated_profit numeric(14,2) GENERATED ALWAYS AS (monthly_revenue - monthly_expenses) STORED,
  evidence_notes text,
  assessed_by uuid NOT NULL REFERENCES users(id),
  assessed_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE business_financial_profiles IS 'Business income assessment; profit is computed by the database.';
CREATE INDEX ix_business_fin ON business_financial_profiles(business_id, assessed_at DESC);

-- ===== PRODUCTS AND POLICIES =====
CREATE TABLE interest_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  method text NOT NULL CHECK (method IN ('flat','reducing')),
  annual_rate_pct numeric(7,4) NOT NULL CHECK (annual_rate_pct >= 0),
  periods_per_year smallint NOT NULL CHECK (periods_per_year > 0),
  processing_fee_type text NOT NULL CHECK (processing_fee_type IN ('none','fixed','percent')),
  processing_fee_value numeric(12,4) NOT NULL DEFAULT 0 CHECK (processing_fee_value >= 0),
  penal_rule jsonb,
  allocation_order text[] NOT NULL,
  rounding_unit numeric(6,2) NOT NULL CHECK (rounding_unit > 0),
  rounding_mode text NOT NULL CHECK (rounding_mode IN ('half_up','up','down')),
  prepayment_rule jsonb,
  holiday_rule text NOT NULL CHECK (holiday_rule IN ('no_shift','next_working_day','previous_working_day')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired')),
  approval_document_file_id uuid REFERENCES files(id),
  approved_by uuid REFERENCES users(id),
  effective_from date,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version),
  CHECK (status = 'draft' OR (approved_by IS NOT NULL AND approval_document_file_id IS NOT NULL AND effective_from IS NOT NULL))
);
COMMENT ON TABLE interest_policies IS 'Versioned calculation policy. No rates are seeded. Approval needs a signed company document.';
CREATE TABLE loan_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  code text NOT NULL,
  name text NOT NULL,
  loan_type text NOT NULL CHECK (loan_type IN ('group','individual','business')),
  repayment_frequency text NOT NULL DEFAULT 'weekly' CHECK (repayment_frequency IN ('weekly')),
  guarantor_required boolean,
  allocation_must_match_total boolean NOT NULL DEFAULT true,
  required_verifications text[] NOT NULL DEFAULT '{}',
  default_interest_policy_id uuid REFERENCES interest_policies(id),
  is_active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);
COMMENT ON TABLE loan_products IS 'Group, individual and business products. Inactive until the company confirms terms.';
CREATE TABLE loan_product_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES loan_products(id),
  option_set text NOT NULL CHECK (option_set IN ('crm_requested','legacy_form')),
  option_type text NOT NULL CHECK (option_type IN ('amount','tenure_weeks')),
  value numeric(14,2) NOT NULL CHECK (value > 0),
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (product_id, option_set, option_type, value)
);
COMMENT ON TABLE loan_product_options IS 'Selectable amounts and tenures. The two supplied amount lists stay separate through option_set.';

-- ===== APPLICATIONS =====
CREATE TABLE loan_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_no text NOT NULL UNIQUE,
  product_id uuid NOT NULL REFERENCES loan_products(id),
  loan_type text NOT NULL CHECK (loan_type IN ('group','individual','business')),
  branch_id uuid NOT NULL REFERENCES branches(id),
  center_id uuid REFERENCES centers(id),
  group_id uuid REFERENCES groups(id),
  business_id uuid REFERENCES businesses(id),
  agent_id uuid NOT NULL REFERENCES agent_profiles(user_id),
  requested_total numeric(14,2) NOT NULL CHECK (requested_total > 0),
  tenure_weeks smallint NOT NULL CHECK (tenure_weeks > 0),
  interest_policy_id uuid REFERENCES interest_policies(id),
  purpose text NOT NULL,
  proposed_first_due_date date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','verification_pending','verification_completed','under_review','correction_required','approved','rejected')),
  submitted_at timestamptz,
  decided_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((loan_type = 'group') = (group_id IS NOT NULL)),
  CHECK ((loan_type = 'business') = (business_id IS NOT NULL))
);
COMMENT ON TABLE loan_applications IS 'Request for credit. One row per group request or per single borrower.';
CREATE INDEX ix_app_status_branch ON loan_applications(status, branch_id, submitted_at);
CREATE INDEX ix_app_agent ON loan_applications(agent_id, created_at DESC);
CREATE INDEX ix_app_group ON loan_applications(group_id) WHERE group_id IS NOT NULL;
CREATE TABLE application_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES loan_applications(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  member_application_no text NOT NULL UNIQUE,
  requested_amount numeric(14,2) NOT NULL CHECK (requested_amount > 0),
  sanctioned_amount numeric(14,2) CHECK (sanctioned_amount > 0),
  member_status text NOT NULL DEFAULT 'pending' CHECK (member_status IN ('pending','approved','rejected','removed')),
  cycle_type text NOT NULL CHECK (cycle_type IN ('first','repeat')),
  income_assessment_id uuid REFERENCES income_assessments(id),
  nominee_id uuid REFERENCES nominees(id),
  guarantor_id uuid REFERENCES guarantors(id),
  profile_snapshot jsonb,
  UNIQUE (application_id, customer_id),
  UNIQUE (id, application_id),
  CHECK (member_status <> 'approved' OR sanctioned_amount IS NOT NULL)
);
COMMENT ON TABLE application_members IS 'Each borrower on an application with their own requested and sanctioned amounts. Single-borrower loans have one row.';
CREATE INDEX ix_appmember_customer ON application_members(customer_id);
CREATE TABLE application_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES loan_applications(id),
  application_member_id uuid REFERENCES application_members(id),
  customer_document_id uuid REFERENCES customer_documents(id),
  file_id uuid REFERENCES files(id),
  label text NOT NULL,
  attached_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(customer_document_id, file_id) = 1)
);
COMMENT ON TABLE application_documents IS 'Pins the exact document versions an application was decided on.';
CREATE INDEX ix_appdoc_application ON application_documents(application_id);

-- ===== VERIFICATION =====
CREATE TABLE verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  verification_type text NOT NULL CHECK (verification_type IN ('aadhaar','pan','voter_id','credit_bureau','bank_account','business_document')),
  subject_document_id uuid REFERENCES customer_documents(id),
  consent_id uuid REFERENCES consent_records(id),
  status text NOT NULL DEFAULT 'not_submitted' CHECK (status IN ('not_submitted','pending','processing','verified','failed','manual_review','rejected','expired')),
  method text CHECK (method IN ('offline_qr','offline_xml','aadhaar_app','otp_ekyc','provider_api','manual')),
  valid_until date,
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  review_remarks text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status IN ('not_submitted','pending') OR consent_id IS NOT NULL)
);
COMMENT ON TABLE verifications IS 'Current state of one check. It cannot go to processing without a consent row.';
CREATE INDEX ix_verif_customer ON verifications(customer_id, verification_type, created_at DESC);
CREATE INDEX ix_verif_queue ON verifications(status, created_at) WHERE status IN ('pending','processing','manual_review');
CREATE TABLE verification_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_id uuid NOT NULL REFERENCES verifications(id),
  attempt_no smallint NOT NULL CHECK (attempt_no > 0),
  provider text NOT NULL,
  is_mock boolean NOT NULL,
  provider_reference text,
  outcome text NOT NULL CHECK (outcome IN ('verified','failed','no_match','error','timeout','manual')),
  name_match_score numeric(5,2) CHECK (name_match_score BETWEEN 0 AND 100),
  result_summary jsonb NOT NULL DEFAULT '{}',
  error_code text,
  initiated_by uuid NOT NULL REFERENCES users(id),
  started_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL,
  UNIQUE (verification_id, attempt_no)
);
COMMENT ON TABLE verification_attempts IS 'Append-only record of each provider call or manual review. result_summary must be redacted.';
CREATE TABLE credit_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_attempt_id uuid NOT NULL UNIQUE REFERENCES verification_attempts(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  bureau text NOT NULL,
  report_reference text NOT NULL,
  score smallint,
  score_note text,
  active_loan_count integer CHECK (active_loan_count >= 0),
  total_outstanding numeric(14,2) CHECK (total_outstanding >= 0),
  monthly_obligation numeric(14,2) CHECK (monthly_obligation >= 0),
  max_days_past_due integer CHECK (max_days_past_due >= 0),
  report_file_id uuid REFERENCES files(id),
  is_mock boolean NOT NULL,
  pulled_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
COMMENT ON TABLE credit_reports IS 'Restricted bureau data. score is NULL when the bureau returns no score; it is never filled in.';
CREATE INDEX ix_credit_customer ON credit_reports(customer_id, pulled_at DESC);

-- ===== APPROVAL =====
CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL UNIQUE REFERENCES loan_applications(id),
  assigned_to uuid REFERENCES users(id),
  decision text CHECK (decision IN ('approved','rejected')),
  sanctioned_total numeric(14,2) CHECK (sanctioned_total > 0),
  sanctioned_tenure_weeks smallint CHECK (sanctioned_tenure_weeks > 0),
  interest_policy_id uuid REFERENCES interest_policies(id),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  remarks text,
  CHECK (decision IS NULL OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decision IS DISTINCT FROM 'approved' OR (sanctioned_total IS NOT NULL AND sanctioned_tenure_weeks IS NOT NULL AND interest_policy_id IS NOT NULL)),
  CHECK (decision IS DISTINCT FROM 'rejected' OR remarks IS NOT NULL)
);
COMMENT ON TABLE approvals IS 'Review case and final decision for an application.';
CREATE TABLE approval_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES loan_applications(id),
  application_member_id uuid REFERENCES application_members(id),
  action text NOT NULL CHECK (action IN ('submitted','review_started','remark_added','correction_requested','resubmitted','member_approved','member_rejected','approved','rejected')),
  from_status text,
  to_status text,
  reason text,
  actor_id uuid NOT NULL REFERENCES users(id),
  acted_at timestamptz NOT NULL DEFAULT now(),
  CHECK (action NOT IN ('correction_requested','member_rejected','rejected') OR reason IS NOT NULL)
);
COMMENT ON TABLE approval_history IS 'Append-only decision trail with user, time and reason.';
CREATE INDEX ix_approval_history_app ON approval_history(application_id, id);

-- ===== LOANS =====
CREATE TABLE loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_no text NOT NULL UNIQUE,
  application_id uuid NOT NULL REFERENCES loan_applications(id),
  application_member_id uuid NOT NULL UNIQUE,
  customer_id uuid NOT NULL REFERENCES customers(id),
  group_id uuid REFERENCES groups(id),
  business_id uuid REFERENCES businesses(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  loan_type text NOT NULL CHECK (loan_type IN ('group','individual','business')),
  sanctioned_amount numeric(14,2) NOT NULL CHECK (sanctioned_amount > 0),
  disbursed_amount numeric(14,2) CHECK (disbursed_amount > 0),
  status text NOT NULL DEFAULT 'sanctioned' CHECK (status IN ('sanctioned','active','closed','written_off','cancelled')),
  sanctioned_at timestamptz NOT NULL,
  activated_at timestamptz,
  closed_at timestamptz,
  closure_type text CHECK (closure_type IN ('scheduled','early','settlement')),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (application_member_id, application_id) REFERENCES application_members(id, application_id),
  CHECK (disbursed_amount IS NULL OR disbursed_amount <= sanctioned_amount),
  CHECK (status NOT IN ('active','closed','written_off') OR (disbursed_amount IS NOT NULL AND activated_at IS NOT NULL)),
  CHECK (status <> 'closed' OR (closed_at IS NOT NULL AND closure_type IS NOT NULL))
);
COMMENT ON TABLE loans IS 'One loan account per borrower, for every product. Group loans share application_id and group_id.';
CREATE INDEX ix_loans_customer ON loans(customer_id);
CREATE INDEX ix_loans_group ON loans(group_id) WHERE group_id IS NOT NULL;
CREATE INDEX ix_loans_branch_status ON loans(branch_id, status);
CREATE TABLE loan_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id),
  customer_id uuid REFERENCES customers(id),
  guarantor_id uuid REFERENCES guarantors(id),
  party_role text NOT NULL CHECK (party_role IN ('borrower','co_borrower','jointly_liable_member','guarantor')),
  liability_share_pct numeric(5,2) CHECK (liability_share_pct BETWEEN 0 AND 100),
  CHECK (num_nonnulls(customer_id, guarantor_id) = 1)
);
COMMENT ON TABLE loan_members IS 'Every party to a loan. Joint-liability rows are created only once the liability model is confirmed.';
CREATE UNIQUE INDEX ux_loan_borrower ON loan_members(loan_id) WHERE party_role = 'borrower';
CREATE INDEX ix_loan_members_customer ON loan_members(customer_id);
CREATE TABLE loan_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES customers(id),
  group_id uuid REFERENCES groups(id),
  cycle_no smallint NOT NULL CHECK (cycle_no > 0),
  loan_id uuid NOT NULL UNIQUE REFERENCES loans(id),
  started_on date NOT NULL,
  ended_on date,
  UNIQUE (customer_id, cycle_no)
);
COMMENT ON TABLE loan_cycles IS 'Numbered cycles per customer; 1 is First Cycle, above 1 is Repeat Cycle.';
CREATE TABLE loan_terms (
  loan_id uuid PRIMARY KEY REFERENCES loans(id),
  interest_policy_id uuid NOT NULL REFERENCES interest_policies(id),
  method text NOT NULL CHECK (method IN ('flat','reducing')),
  annual_rate_pct numeric(7,4) NOT NULL CHECK (annual_rate_pct >= 0),
  periods_per_year smallint NOT NULL CHECK (periods_per_year > 0),
  tenure_weeks smallint NOT NULL CHECK (tenure_weeks > 0),
  processing_fee numeric(14,2) NOT NULL DEFAULT 0 CHECK (processing_fee >= 0),
  effective_annual_rate_pct numeric(8,4) NOT NULL,
  allocation_order text[] NOT NULL,
  rounding_unit numeric(6,2) NOT NULL,
  rounding_mode text NOT NULL,
  penal_rule jsonb,
  prepayment_rule jsonb,
  holiday_rule text NOT NULL,
  policy_snapshot jsonb NOT NULL,
  frozen_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE loan_terms IS 'Terms frozen at sanction. Later policy edits never change an existing loan.';
CREATE TABLE repayment_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id),
  version_no smallint NOT NULL CHECK (version_no > 0),
  principal_total numeric(14,2) NOT NULL CHECK (principal_total > 0),
  interest_total numeric(14,2) NOT NULL CHECK (interest_total >= 0),
  instalment_count smallint NOT NULL CHECK (instalment_count > 0),
  is_current boolean NOT NULL DEFAULT true,
  reason text NOT NULL,
  engine_version text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (loan_id, version_no)
);
COMMENT ON TABLE repayment_schedules IS 'Schedule header. A change creates a new version.';
CREATE UNIQUE INDEX ux_schedule_current ON repayment_schedules(loan_id) WHERE is_current;
CREATE TABLE repayment_instalments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES repayment_schedules(id),
  loan_id uuid NOT NULL REFERENCES loans(id),
  instalment_no smallint NOT NULL CHECK (instalment_no > 0),
  due_date date NOT NULL,
  principal_due numeric(14,2) NOT NULL CHECK (principal_due >= 0),
  interest_due numeric(14,2) NOT NULL CHECK (interest_due >= 0),
  total_due numeric(14,2) GENERATED ALWAYS AS (principal_due + interest_due) STORED,
  principal_paid numeric(14,2) NOT NULL DEFAULT 0 CHECK (principal_paid >= 0),
  interest_paid numeric(14,2) NOT NULL DEFAULT 0 CHECK (interest_paid >= 0),
  UNIQUE (schedule_id, instalment_no),
  UNIQUE (schedule_id, due_date),
  CHECK (principal_paid <= principal_due),
  CHECK (interest_paid <= interest_due)
);
COMMENT ON TABLE repayment_instalments IS 'One row per instalment. Paid columns are a cache rebuilt from allocations; status is derived.';
CREATE INDEX ix_instalment_due ON repayment_instalments(due_date, loan_id) WHERE principal_paid + interest_paid < principal_due + interest_due;
CREATE INDEX ix_instalment_loan ON repayment_instalments(loan_id, instalment_no);

-- ===== DISBURSEMENT =====
CREATE TABLE disbursements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disbursement_no text NOT NULL UNIQUE,
  loan_id uuid NOT NULL REFERENCES loans(id),
  approved_amount numeric(14,2) NOT NULL CHECK (approved_amount > 0),
  net_amount numeric(14,2) NOT NULL CHECK (net_amount > 0),
  deductions jsonb NOT NULL DEFAULT '[]',
  payment_method text NOT NULL CHECK (payment_method IN ('bank_transfer','upi','cash','other')),
  beneficiary_name text NOT NULL,
  bank_account_id uuid REFERENCES customer_bank_accounts(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','successful','failed','reversed')),
  prepared_by uuid NOT NULL REFERENCES users(id),
  authorised_by uuid REFERENCES users(id),
  disbursed_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (net_amount <= approved_amount),
  CHECK (payment_method <> 'bank_transfer' OR bank_account_id IS NOT NULL),
  CHECK (status NOT IN ('successful','reversed') OR (authorised_by IS NOT NULL AND disbursed_on IS NOT NULL))
);
COMMENT ON TABLE disbursements IS 'Payment instruction for one loan. Separate from approval.';
CREATE UNIQUE INDEX ux_disbursement_live ON disbursements(loan_id) WHERE status IN ('pending','processing','successful');
CREATE INDEX ix_disbursement_status ON disbursements(status, created_at);
CREATE TABLE disbursement_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  disbursement_id uuid NOT NULL REFERENCES disbursements(id),
  attempt_no smallint NOT NULL CHECK (attempt_no > 0),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  result text NOT NULL CHECK (result IN ('successful','failed','reversed')),
  transaction_reference text,
  evidence_file_id uuid REFERENCES files(id),
  failure_reason text,
  occurred_at timestamptz NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (disbursement_id, attempt_no),
  CHECK (result <> 'successful' OR (transaction_reference IS NOT NULL AND evidence_file_id IS NOT NULL)),
  CHECK (result <> 'failed' OR failure_reason IS NOT NULL)
);
COMMENT ON TABLE disbursement_transactions IS 'Append-only transfer attempts. Success needs both a reference and an evidence file.';
CREATE UNIQUE INDEX ux_disb_txn_ref ON disbursement_transactions(transaction_reference) WHERE result = 'successful';

-- ===== COLLECTION =====
CREATE TABLE collection_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id),
  agent_id uuid NOT NULL REFERENCES agent_profiles(user_id),
  effective_from date NOT NULL,
  effective_to date,
  assigned_by uuid NOT NULL REFERENCES users(id),
  reason text,
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
COMMENT ON TABLE collection_assignments IS 'Agent responsible for collecting each loan, with history.';
CREATE UNIQUE INDEX ux_collection_assign_active ON collection_assignments(loan_id) WHERE effective_to IS NULL;
CREATE INDEX ix_collection_assign_agent ON collection_assignments(agent_id) WHERE effective_to IS NULL;
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no text NOT NULL UNIQUE,
  client_uuid uuid NOT NULL UNIQUE,
  loan_id uuid NOT NULL REFERENCES loans(id),
  collection_batch_id uuid,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  payment_mode text NOT NULL CHECK (payment_mode IN ('cash','upi','bank_transfer','other')),
  transaction_reference text,
  paid_by_name text,
  paid_through_leader boolean NOT NULL DEFAULT false,
  collected_by uuid NOT NULL REFERENCES users(id),
  collected_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  captured_offline boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('pending_confirmation','posted','rejected','reversed')),
  remarks text,
  CHECK (payment_mode = 'cash' OR transaction_reference IS NOT NULL)
);
COMMENT ON TABLE payments IS 'A collection entry. Only posted payments reach the ledger. Amount, loan and time are immutable.';
CREATE UNIQUE INDEX ux_payment_txn_ref ON payments(payment_mode, transaction_reference, loan_id) WHERE transaction_reference IS NOT NULL AND status <> 'rejected';
CREATE INDEX ix_payments_loan ON payments(loan_id, collected_at);
CREATE INDEX ix_payments_agent_day ON payments(collected_by, collected_at);
CREATE INDEX ix_payments_batch ON payments(collection_batch_id) WHERE collection_batch_id IS NOT NULL;
CREATE TABLE payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  instalment_id uuid REFERENCES repayment_instalments(id),
  component text NOT NULL CHECK (component IN ('principal','interest','fee','penalty','advance')),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  reverses_allocation_id uuid UNIQUE REFERENCES payment_allocations(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (component NOT IN ('principal','interest') OR instalment_id IS NOT NULL),
  CHECK ((amount < 0) = (reverses_allocation_id IS NOT NULL))
);
COMMENT ON TABLE payment_allocations IS 'Append-only split of a payment over instalments and components. Reversals add negative mirror rows.';
CREATE INDEX ix_alloc_payment ON payment_allocations(payment_id);
CREATE INDEX ix_alloc_instalment ON payment_allocations(instalment_id);
CREATE TABLE payment_reversals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payments(id),
  reason text NOT NULL,
  evidence_file_id uuid REFERENCES files(id),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected')),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  decision_remarks text,
  CHECK (status = 'requested' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decided_by IS DISTINCT FROM requested_by)
);
COMMENT ON TABLE payment_reversals IS 'Correction workflow. The requester can never approve their own reversal.';
CREATE UNIQUE INDEX ux_reversal_open ON payment_reversals(payment_id) WHERE status IN ('requested','approved');
CREATE TABLE loan_ledger (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  loan_id uuid NOT NULL REFERENCES loans(id),
  posting_id uuid NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('disbursement','disbursement_reversal','interest_demand','fee_demand','penalty_demand','payment','payment_reversal','advance_applied','fee_netted','waiver','write_off')),
  component text NOT NULL CHECK (component IN ('principal','interest','fee','penalty','advance')),
  debit numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  value_date date NOT NULL,
  payment_id uuid REFERENCES payments(id),
  disbursement_id uuid REFERENCES disbursements(id),
  instalment_id uuid REFERENCES repayment_instalments(id),
  reverses_entry_id bigint UNIQUE REFERENCES loan_ledger(id),
  narration text NOT NULL,
  posted_by uuid NOT NULL REFERENCES users(id),
  posted_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((debit > 0) <> (credit > 0)),
  CHECK (entry_type NOT IN ('payment','payment_reversal') OR payment_id IS NOT NULL),
  CHECK (entry_type NOT IN ('disbursement','disbursement_reversal','fee_netted') OR disbursement_id IS NOT NULL),
  CHECK (entry_type NOT IN ('payment_reversal','disbursement_reversal') OR reverses_entry_id IS NOT NULL)
);
COMMENT ON TABLE loan_ledger IS 'Append-only financial truth per loan. Debit raises what the borrower owes; credit lowers it.';
CREATE INDEX ix_ledger_loan ON loan_ledger(loan_id, id);
CREATE INDEX ix_ledger_value_date ON loan_ledger(value_date, entry_type);
CREATE INDEX ix_ledger_payment ON loan_ledger(payment_id) WHERE payment_id IS NOT NULL;
CREATE UNIQUE INDEX ux_interest_demand ON loan_ledger(instalment_id) WHERE entry_type = 'interest_demand';
CREATE TABLE collection_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_no text NOT NULL UNIQUE,
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id),
  language text NOT NULL DEFAULT 'ta' CHECK (language IN ('ta','en','ta_en')),
  generated_document_id uuid,
  outstanding_after numeric(14,2) NOT NULL CHECK (outstanding_after >= 0),
  issued_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  void_reason text
);
COMMENT ON TABLE collection_receipts IS 'One numbered receipt per posted payment. A reversed payment voids its receipt and keeps the number.';
CREATE TABLE cash_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES agent_profiles(user_id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  business_date date NOT NULL,
  expected_cash numeric(14,2) NOT NULL CHECK (expected_cash >= 0),
  declared_cash numeric(14,2) NOT NULL CHECK (declared_cash >= 0),
  counted_cash numeric(14,2) CHECK (counted_cash >= 0),
  variance numeric(14,2) GENERATED ALWAYS AS (counted_cash - expected_cash) STORED,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','accepted','disputed')),
  received_by uuid REFERENCES users(id),
  remarks text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (agent_id, business_date),
  CHECK (status = 'submitted' OR (counted_cash IS NOT NULL AND received_by IS NOT NULL))
);
COMMENT ON TABLE cash_handovers IS 'Recommended: end-of-day cash reconciliation between agent and branch.';
CREATE TABLE followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id uuid NOT NULL REFERENCES loans(id),
  agent_id uuid NOT NULL REFERENCES users(id),
  channel text NOT NULL CHECK (channel IN ('meeting','visit','phone','sms','whatsapp')),
  contacted_at timestamptz NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('promise_to_pay','paid','not_available','hardship','dispute','other')),
  promised_amount numeric(14,2) CHECK (promised_amount > 0),
  promised_date date,
  next_followup_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (outcome <> 'promise_to_pay' OR promised_date IS NOT NULL)
);
COMMENT ON TABLE followups IS 'Every borrower contact about dues, kept as evidence of fair conduct.';
CREATE INDEX ix_followups_loan ON followups(loan_id, contacted_at DESC);
CREATE INDEX ix_followups_next ON followups(agent_id, next_followup_at);
CREATE TABLE grievances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_no text NOT NULL UNIQUE,
  customer_id uuid NOT NULL REFERENCES customers(id),
  loan_id uuid REFERENCES loans(id),
  category text NOT NULL CHECK (category IN ('recovery_conduct','interest_or_charges','receipt','data_privacy','service','other')),
  description text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','escalated')),
  assigned_to uuid REFERENCES users(id),
  resolution text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CHECK (status <> 'resolved' OR (resolution IS NOT NULL AND resolved_at IS NOT NULL))
);
COMMENT ON TABLE grievances IS 'Recommended: borrower complaints register.';
CREATE INDEX ix_grievances_status ON grievances(status, opened_at);

-- ===== DOCUMENTS =====
CREATE TABLE document_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  name text NOT NULL,
  language text NOT NULL CHECK (language IN ('ta','en','ta_en')),
  html_body text NOT NULL,
  css_body text NOT NULL DEFAULT '',
  field_schema jsonb NOT NULL,
  page_setup jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired')),
  source_file_id uuid REFERENCES files(id),
  legal_text_confirmed_by text,
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (code, version),
  CHECK (status = 'draft' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK (code <> 'TAMIL_UNDERTAKING' OR status = 'draft' OR (legal_text_confirmed_by IS NOT NULL AND source_file_id IS NOT NULL))
);
COMMENT ON TABLE document_templates IS 'Versioned HTML templates. The undertaking cannot go active without a confirmed transcription and its source scan.';
CREATE UNIQUE INDEX ux_template_active ON document_templates(code) WHERE status = 'active';
CREATE TABLE generated_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_no text NOT NULL UNIQUE,
  template_id uuid NOT NULL REFERENCES document_templates(id),
  application_id uuid REFERENCES loan_applications(id),
  application_member_id uuid REFERENCES application_members(id),
  loan_id uuid REFERENCES loans(id),
  payment_id uuid REFERENCES payments(id),
  file_id uuid REFERENCES files(id),
  data_snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','ready','failed')),
  error_message text,
  generated_by uuid NOT NULL REFERENCES users(id),
  generated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(application_id, loan_id, payment_id) >= 1),
  CHECK (status <> 'ready' OR file_id IS NOT NULL)
);
COMMENT ON TABLE generated_documents IS 'Every rendered PDF with the exact data and template version used.';
CREATE INDEX ix_gendoc_application ON generated_documents(application_id);
CREATE INDEX ix_gendoc_loan ON generated_documents(loan_id);
ALTER TABLE collection_receipts ADD CONSTRAINT receipt_document_fk FOREIGN KEY (generated_document_id) REFERENCES generated_documents(id);
CREATE TABLE signed_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  generated_document_id uuid NOT NULL REFERENCES generated_documents(id),
  signer_role text NOT NULL CHECK (signer_role IN ('borrower','group_leader','contact_officer','guarantor','admin')),
  signer_name text NOT NULL,
  signature_method text NOT NULL CHECK (signature_method IN ('ink','thumb_impression','digital')),
  file_id uuid NOT NULL REFERENCES files(id),
  signed_on date NOT NULL,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE signed_documents IS 'Signed copies, one row per signer.';
CREATE INDEX ix_signed_gendoc ON signed_documents(generated_document_id);

-- ===== SYSTEM =====
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id),
  customer_id uuid REFERENCES customers(id),
  channel text NOT NULL CHECK (channel IN ('in_app','sms','whatsapp','email')),
  template_code text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','failed','read')),
  provider_reference text,
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  read_at timestamptz,
  CHECK (num_nonnulls(user_id, customer_id) = 1)
);
COMMENT ON TABLE notifications IS 'Outbound and in-app messages. Payload holds no identity numbers.';
CREATE INDEX ix_notif_user ON notifications(user_id, scheduled_for DESC);
CREATE INDEX ix_notif_queue ON notifications(scheduled_for) WHERE status = 'queued';
CREATE TABLE audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid REFERENCES users(id),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before_data jsonb,
  after_data jsonb,
  reason text,
  ip_address inet,
  request_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE audit_logs IS 'Append-only activity log, including views of sensitive documents. Values are masked before writing.';
CREATE INDEX ix_audit_entity ON audit_logs(entity_type, entity_id, id DESC);
CREATE INDEX ix_audit_actor ON audit_logs(actor_id, occurred_at DESC);
CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb,
  value_type text NOT NULL,
  is_confirmed boolean NOT NULL DEFAULT false,
  question_ref text,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE settings IS 'System configuration. is_confirmed=false marks a value still awaiting a company answer.';
CREATE TABLE integration_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL,
  operation text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('outbound','inbound')),
  request_id uuid NOT NULL,
  http_status smallint,
  latency_ms integer CHECK (latency_ms >= 0),
  outcome text NOT NULL CHECK (outcome IN ('success','failure','timeout')),
  error_code text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE integration_logs IS 'Technical log of provider calls. No request or response bodies.';
CREATE INDEX ix_integration_provider ON integration_logs(provider, occurred_at DESC);
CREATE TABLE holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid REFERENCES branches(id),
  holiday_date date NOT NULL,
  name text NOT NULL,
  UNIQUE NULLS NOT DISTINCT (branch_id, holiday_date)
);
COMMENT ON TABLE holidays IS 'Non-working days. branch_id NULL applies to every branch.';
CREATE TABLE number_sequences (
  scope text PRIMARY KEY,
  prefix text NOT NULL,
  last_value bigint NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  pad_length smallint NOT NULL DEFAULT 6
);
COMMENT ON TABLE number_sequences IS 'Row-locked counters for human-readable numbers, so a rolled-back transaction leaves no gap.';
CREATE TABLE idempotency_keys (
  key uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  endpoint text NOT NULL,
  request_hash char(64) NOT NULL,
  response_status smallint,
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, endpoint, key)
);
COMMENT ON TABLE idempotency_keys IS 'Stored responses for money endpoints, so a retry never posts twice.';
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only; % is not allowed', TG_TABLE_NAME, TG_OP USING ERRCODE = 'restrict_violation';
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['loan_ledger','payment_allocations','audit_logs','approval_history','verification_attempts','disbursement_transactions'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%1$s_append_only BEFORE UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t);
  END LOOP;
END $$;

CREATE FUNCTION guard_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payments are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'only payment status may change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('pending_confirmation','posted'),('pending_confirmation','rejected'),('posted','reversed')) THEN
    RAISE EXCEPTION 'invalid payment transition % -> %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_payments_guard BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION guard_payment();

-- At COMMIT: a posted payment must equal its allocations and its ledger credit; a reversed one must net to zero.
CREATE FUNCTION check_payment_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid; p payments%ROWTYPE; alloc numeric; led numeric; expected numeric;
BEGIN
  pid := CASE WHEN TG_TABLE_NAME = 'payments' THEN (to_jsonb(NEW)->>'id')::uuid ELSE (to_jsonb(NEW)->>'payment_id')::uuid END;
  IF pid IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO p FROM payments WHERE id = pid;
  SELECT COALESCE(SUM(amount),0) INTO alloc FROM payment_allocations WHERE payment_id = pid;
  SELECT COALESCE(SUM(credit - debit),0) INTO led FROM loan_ledger WHERE payment_id = pid AND entry_type IN ('payment','payment_reversal');
  expected := CASE WHEN p.status = 'posted' THEN p.amount ELSE 0 END;
  IF alloc <> expected OR led <> expected THEN
    RAISE EXCEPTION 'payment % out of balance: status %, expected %, allocated %, ledger %', p.payment_no, p.status, expected, alloc, led USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_payment_balanced AFTER INSERT OR UPDATE ON payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_balanced();
CREATE CONSTRAINT TRIGGER trg_alloc_balanced AFTER INSERT ON payment_allocations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_balanced();
CREATE CONSTRAINT TRIGGER trg_ledger_balanced AFTER INSERT ON loan_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_balanced();

-- A disbursement can only be successful when a successful transaction with evidence backs it.
CREATE FUNCTION check_disbursement_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'successful' AND NOT EXISTS (
     SELECT 1 FROM disbursement_transactions t WHERE t.disbursement_id = NEW.id AND t.result = 'successful' AND t.amount = NEW.net_amount) THEN
    RAISE EXCEPTION 'disbursement % has no matching successful transaction', NEW.disbursement_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_disbursement_evidence AFTER INSERT OR UPDATE ON disbursements DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_disbursement_evidence();

-- Only files explicitly cleared for Google Drive may be queued for copying.
CREATE FUNCTION guard_drive_copy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM files f WHERE f.id = NEW.file_id AND f.drive_allowed) THEN
    RAISE EXCEPTION 'file % is not cleared for Google Drive', NEW.file_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_drive_copy_guard BEFORE INSERT OR UPDATE ON file_replicas FOR EACH ROW EXECUTE FUNCTION guard_drive_copy();

CREATE VIEW v_loan_balances AS
SELECT l.id AS loan_id,
  COALESCE(SUM(g.debit - g.credit) FILTER (WHERE g.component = 'principal'),0) AS principal_outstanding,
  COALESCE(SUM(g.debit - g.credit) FILTER (WHERE g.component = 'interest'),0)  AS interest_due_unpaid,
  COALESCE(SUM(g.debit - g.credit) FILTER (WHERE g.component = 'fee'),0)       AS fees_due_unpaid,
  COALESCE(SUM(g.debit - g.credit) FILTER (WHERE g.component = 'penalty'),0)   AS penalty_due_unpaid,
  COALESCE(SUM(g.credit - g.debit) FILTER (WHERE g.component = 'advance'),0)   AS advance_held
FROM loans l LEFT JOIN loan_ledger g ON g.loan_id = l.id GROUP BY l.id;

CREATE VIEW v_overdue_loans AS
SELECT i.loan_id, MIN(i.due_date) AS oldest_unpaid_due_date,
  (now() AT TIME ZONE 'Asia/Kolkata')::date - MIN(i.due_date) AS days_overdue,
  SUM(i.total_due - i.principal_paid - i.interest_paid) AS overdue_amount,
  COUNT(*) AS unpaid_instalments
FROM repayment_instalments i
JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
JOIN loans l ON l.id = i.loan_id AND l.status = 'active'
WHERE i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date
  AND i.principal_paid + i.interest_paid < i.total_due
GROUP BY i.loan_id;
