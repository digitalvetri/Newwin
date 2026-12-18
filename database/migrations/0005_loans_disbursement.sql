-- Migration 0005 (Slice 6): approval, disbursement and ledger.
-- Adds; changes nothing in 0001 to 0004. Change request recorded in docs/decisions/0004-reconciliation-and-reauth.md.

-- ===== A fresh password or TOTP check before a sensitive action (§27.15 policy approve, §27.20 authorise) =====
ALTER TABLE user_sessions ADD COLUMN reauth_at timestamptz;
COMMENT ON COLUMN user_sessions.reauth_at IS 'When the user last confirmed their password or TOTP in this session. Sensitive actions need it within 5 minutes.';

-- ===== How a processing fee is collected (§18.2 "deducted or paid separately", Q-25) =====
-- 0001 has the fee type and value but nowhere to say whether the fee comes out of the disbursement.
ALTER TABLE interest_policies ADD COLUMN processing_fee_collection text CHECK (processing_fee_collection IN ('deducted','paid_separately'));
ALTER TABLE interest_policies ADD CONSTRAINT interest_policies_fee_collection CHECK ((processing_fee_type = 'none') = (processing_fee_collection IS NULL));

-- ===== Approved policies never change (§18.2: "Approved policies cannot be edited; a change makes a new version") =====
CREATE FUNCTION guard_interest_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'interest policies are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'draft' THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'approved' AND NEW.status = 'retired' AND (to_jsonb(NEW) - 'status') = (to_jsonb(OLD) - 'status') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'interest policy % v% is %; draft a new version instead', OLD.code, OLD.version, OLD.status USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER trg_interest_policy_guard BEFORE UPDATE OR DELETE ON interest_policies FOR EACH ROW EXECUTE FUNCTION guard_interest_policy();

-- ===== Money moved means the ledger shows it (§17.4: "Successful: principal posted"; "Reversed: opposite entry posted") =====
-- Checked at COMMIT, beside 0001's trg_disbursement_evidence, so success needs both the evidence and the posting.
CREATE FUNCTION check_disbursement_posted() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE posted numeric; reversed numeric;
BEGIN
  IF NEW.status NOT IN ('successful','reversed') THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(SUM(debit) FILTER (WHERE entry_type = 'disbursement'),0),
         COALESCE(SUM(credit) FILTER (WHERE entry_type = 'disbursement_reversal'),0)
    INTO posted, reversed
    FROM loan_ledger WHERE disbursement_id = NEW.id AND component = 'principal';
  IF posted <> NEW.approved_amount THEN
    RAISE EXCEPTION 'disbursement % is % but the ledger shows principal % for it', NEW.disbursement_no, NEW.status, posted USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'reversed' AND reversed <> posted THEN
    RAISE EXCEPTION 'disbursement % is reversed but its principal is not reversed in the ledger', NEW.disbursement_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_disbursement_posted AFTER INSERT OR UPDATE ON disbursements DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_disbursement_posted();

-- ===== Reconciliation (§17.6, §33.3) =====
-- One row per run and one per difference found. Both append-only: a later clean run does not hide an earlier finding.
CREATE TABLE reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_date date NOT NULL,
  checks text[] NOT NULL,
  loans_checked integer NOT NULL CHECK (loans_checked >= 0),
  finding_count integer NOT NULL CHECK (finding_count >= 0),
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL,
  triggered_by text NOT NULL CHECK (triggered_by IN ('schedule','manual')),
  CHECK (finished_at >= started_at)
);
COMMENT ON TABLE reconciliation_runs IS 'Each daily or manual reconciliation run (§17.6, §33.3). Append-only.';
CREATE INDEX ix_recon_runs_date ON reconciliation_runs(run_date DESC, finished_at DESC);
CREATE TABLE reconciliation_findings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES reconciliation_runs(id),
  check_code text NOT NULL,
  loan_id uuid REFERENCES loans(id),
  instalment_id uuid REFERENCES repayment_instalments(id),
  detail text NOT NULL,
  expected text,
  actual text
);
COMMENT ON TABLE reconciliation_findings IS 'One difference found by a reconciliation run. Append-only.';
CREATE INDEX ix_recon_findings_run ON reconciliation_findings(run_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reconciliation_runs','reconciliation_findings'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%1$s_append_only BEFORE UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON reconciliation_runs, reconciliation_findings TO newwin_app;
GRANT USAGE, SELECT ON SEQUENCE reconciliation_findings_id_seq TO newwin_app;

-- ===== Statement and due-list lookups =====
CREATE INDEX ix_ledger_disbursement ON loan_ledger(disbursement_id) WHERE disbursement_id IS NOT NULL;
CREATE INDEX ix_disb_txn ON disbursement_transactions(disbursement_id, attempt_no);
