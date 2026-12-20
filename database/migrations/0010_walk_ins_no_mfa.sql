-- Migration 0010: verify a person before they become a customer, and remove MFA.
-- Change requests: docs/decisions/0010-remove-mfa.md and docs/decisions/0011-walk-in-verification.md.

-- ===== MFA removed (decision 0010) =====
-- No unused secrets stay on disk. auth_tokens keeps its purpose CHECK: old mfa_challenge rows
-- simply expire.
ALTER TABLE users DROP COLUMN mfa_enabled, DROP COLUMN mfa_secret_enc, DROP COLUMN mfa_recovery_hashes;
ALTER TABLE user_sessions DROP COLUMN mfa_passed_at;
DELETE FROM settings WHERE key = 'agent_mfa_enabled';

-- ===== Walk-ins (decision 0011) =====
-- A person who came in and is being verified. They become a customer only after their Aadhaar
-- check is Verified. Nothing here holds a full Aadhaar number (rule 5): last four digits only.
CREATE TABLE walk_ins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  walk_in_code text NOT NULL UNIQUE,
  organization_id uuid NOT NULL REFERENCES organizations(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  center_id uuid NOT NULL REFERENCES centers(id),
  full_name text NOT NULL CHECK (length(btrim(full_name)) >= 2),
  date_of_birth date NOT NULL,
  gender text CHECK (gender IN ('female','male','other','undisclosed')),
  primary_mobile text NOT NULL CHECK (primary_mobile ~ '^[6-9][0-9]{9}$'),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_review','verified','rejected','converted')),
  aadhaar_last4 char(4) CHECK (aadhaar_last4 ~ '^[0-9]{4}$'),
  customer_id uuid UNIQUE REFERENCES customers(id),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'converted') = (customer_id IS NOT NULL))
);
COMMENT ON TABLE walk_ins IS 'A person being verified before registration. Becomes a customer only after Aadhaar is Verified.';
CREATE INDEX ix_walk_ins_status ON walk_ins(status, created_at DESC);
CREATE INDEX ix_walk_ins_center ON walk_ins(center_id);
CREATE INDEX ix_walk_ins_created_by ON walk_ins(created_by);

-- Masked images of the Aadhaar evidence. Pages of an e-Aadhaar PDF are stored as masked images;
-- the PDF itself is never stored (its text holds the full number).
CREATE TABLE walk_in_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  walk_in_id uuid NOT NULL REFERENCES walk_ins(id),
  document_type text NOT NULL CHECK (document_type IN ('aadhaar_front','aadhaar_back','aadhaar_pdf_page')),
  file_id uuid NOT NULL REFERENCES files(id),
  page_no smallint NOT NULL DEFAULT 1 CHECK (page_no > 0),
  is_masked boolean NOT NULL CHECK (is_masked),
  qr_found boolean NOT NULL DEFAULT false,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  uploaded_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE walk_in_documents IS 'Masked Aadhaar images for a walk-in. A row cannot exist unless the image passed the masking check.';
CREATE INDEX ix_walk_in_documents ON walk_in_documents(walk_in_id);

-- Consent and checks can belong to a walk-in before a customer exists. On conversion the rows
-- keep walk_in_id and gain customer_id, so the customer's Aadhaar check carries over.
ALTER TABLE consent_records ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE consent_records ADD COLUMN walk_in_id uuid REFERENCES walk_ins(id);
ALTER TABLE consent_records ADD CONSTRAINT consent_has_subject CHECK (customer_id IS NOT NULL OR walk_in_id IS NOT NULL);
CREATE INDEX ix_consent_walk_in ON consent_records(walk_in_id, purpose, granted_at DESC) WHERE walk_in_id IS NOT NULL;

ALTER TABLE verifications ALTER COLUMN customer_id DROP NOT NULL;
ALTER TABLE verifications ADD COLUMN walk_in_id uuid REFERENCES walk_ins(id);
ALTER TABLE verifications ADD CONSTRAINT verification_has_subject CHECK (customer_id IS NOT NULL OR walk_in_id IS NOT NULL);
CREATE INDEX ix_verif_walk_in ON verifications(walk_in_id, verification_type, created_at DESC) WHERE walk_in_id IS NOT NULL;
-- One open check per walk-in and type, as 0004 does for customers.
CREATE UNIQUE INDEX ux_verification_open_walk_in ON verifications(walk_in_id, verification_type)
  WHERE walk_in_id IS NOT NULL AND customer_id IS NULL AND status IN ('pending','processing','manual_review');

-- The consent must belong to the same person as the check: same customer, or same walk-in.
CREATE OR REPLACE FUNCTION check_verification_consent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c consent_records%ROWTYPE;
  needed text;
  starting boolean;
BEGIN
  IF NEW.consent_id IS NULL THEN
    RETURN NEW; -- 0001's CHECK refuses a started check without consent
  END IF;
  SELECT * INTO c FROM consent_records WHERE id = NEW.consent_id;
  IF NOT (
    (NEW.customer_id IS NOT NULL AND c.customer_id = NEW.customer_id)
    OR (NEW.walk_in_id IS NOT NULL AND c.walk_in_id = NEW.walk_in_id)
  ) THEN
    RAISE EXCEPTION 'consent % belongs to another person', NEW.consent_id USING ERRCODE = 'check_violation';
  END IF;
  needed := CASE NEW.verification_type
    WHEN 'aadhaar' THEN 'aadhaar_verification'
    WHEN 'pan' THEN 'pan_verification'
    WHEN 'credit_bureau' THEN 'credit_bureau'
    ELSE NULL END;
  IF needed IS NOT NULL AND c.purpose <> needed THEN
    RAISE EXCEPTION 'a % check needs % consent, not %', NEW.verification_type, needed, c.purpose USING ERRCODE = 'check_violation';
  END IF;
  -- Validity is checked when a check starts: a consent withdrawn later does not undo a past result (§8.2).
  starting := NEW.status NOT IN ('not_submitted','pending')
    AND (TG_OP = 'INSERT' OR OLD.status IN ('not_submitted','pending','failed','expired') OR OLD.consent_id IS DISTINCT FROM NEW.consent_id);
  IF starting AND (c.withdrawn_at IS NOT NULL OR (c.expires_at IS NOT NULL AND c.expires_at <= now())) THEN
    RAISE EXCEPTION 'consent % is withdrawn or expired', NEW.consent_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- A walk-in becomes a customer only with a Verified Aadhaar check (decision 0011).
CREATE FUNCTION check_walk_in_conversion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'converted' AND OLD.status IS DISTINCT FROM 'converted' THEN
    IF NOT EXISTS (
      SELECT 1 FROM verifications v
       WHERE v.walk_in_id = NEW.id AND v.verification_type = 'aadhaar' AND v.status = 'verified'
    ) THEN
      RAISE EXCEPTION 'walk-in % has no verified Aadhaar check', NEW.walk_in_code USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status = 'converted' AND NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    RAISE EXCEPTION 'a converted walk-in keeps its customer' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_walk_in_conversion BEFORE UPDATE ON walk_ins FOR EACH ROW EXECUTE FUNCTION check_walk_in_conversion();

-- Walk-in codes NWW-000001.
INSERT INTO number_sequences (scope, prefix, last_value, pad_length)
VALUES ('walk_in', 'NWW-', 0, 6)
ON CONFLICT (scope) DO NOTHING;

GRANT SELECT, INSERT, UPDATE ON walk_ins, walk_in_documents TO newwin_app;
