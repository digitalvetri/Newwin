-- Migration 0004 (Slice 5): groups, applications and manual verification.
-- Adds; changes nothing in 0001. Change request recorded in docs/decisions/0003-correction-items.md.

-- ===== Consent before any check (§8.1 rule 1, §8.8) =====
-- 0001 already refuses a started check with no consent_id. This trigger also refuses a consent that
-- belongs to another customer, is withdrawn or expired, or (for the three checks §8.2 names a
-- purpose for) is for another purpose. Voter ID, bank and business documents have no purpose of
-- their own in §8.2; the API maps them through the unconfirmed setting verification_consent_purposes.
CREATE FUNCTION check_verification_consent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c consent_records%ROWTYPE;
  needed text;
  starting boolean;
BEGIN
  IF NEW.consent_id IS NULL THEN
    RETURN NEW; -- 0001's CHECK refuses a started check without consent
  END IF;
  SELECT * INTO c FROM consent_records WHERE id = NEW.consent_id;
  IF c.customer_id <> NEW.customer_id THEN
    RAISE EXCEPTION 'consent % belongs to another customer', NEW.consent_id USING ERRCODE = 'check_violation';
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
CREATE TRIGGER trg_verification_consent BEFORE INSERT OR UPDATE ON verifications FOR EACH ROW EXECUTE FUNCTION check_verification_consent();

-- One open check per customer, type and document: a second start is 409 already_processing.
CREATE UNIQUE INDEX ux_verification_open ON verifications(customer_id, verification_type, COALESCE(subject_document_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE status IN ('pending','processing','manual_review');

-- ===== Items an admin flags when returning an application (§15.4, §27.18 request-correction) =====
CREATE TABLE application_correction_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES loan_applications(id),
  application_member_id uuid,
  field text NOT NULL,
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES users(id),
  FOREIGN KEY (application_member_id, application_id) REFERENCES application_members(id, application_id),
  CHECK ((resolved_at IS NULL) = (resolved_by IS NULL))
);
COMMENT ON TABLE application_correction_items IS 'What an admin asked to be fixed. Open items are the only fields an agent may edit on a returned application.';
CREATE INDEX ix_correction_open ON application_correction_items(application_id) WHERE resolved_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON application_correction_items TO newwin_app;

-- ===== Numbers =====
-- Group codes NWG-000001 (§27.12). Application numbers NWA-<year>-000001 (§27.16) use one row per
-- year, created by the API when the year's first application is made.
INSERT INTO number_sequences (scope, prefix, last_value, pad_length)
VALUES ('group', 'NWG-', 0, 6)
ON CONFLICT (scope) DO NOTHING;
