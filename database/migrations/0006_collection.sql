-- Migration 0006 (Slice 7): collection, receipts, reversals, overdue follow-ups.
-- Adds; changes nothing in 0001 to 0005. Change request recorded in docs/decisions/0005-collection.md.

-- ===== Who confirmed or rejected a UPI or bank payment (§19.5) =====
-- payments lets only its status change (guard_payment), so the decision is its own append-only row.
CREATE TABLE payment_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id),
  decision text NOT NULL CHECK (decision IN ('posted','rejected')),
  remarks text,
  decided_by uuid NOT NULL REFERENCES users(id),
  decided_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE payment_confirmations IS 'Admin decision on a UPI or bank payment against the statement (§19.5). Append-only.';

-- ===== Follow-ups are evidence of fair conduct (§20.3, §20.4): never edited =====
ALTER TABLE followups ADD COLUMN outside_hours_reason text;
COMMENT ON COLUMN followups.outside_hours_reason IS 'Required when the contact was outside the permitted hours (§20.4); admins are alerted.';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payment_confirmations','followups'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%1$s_append_only BEFORE UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t);
  END LOOP;
END $$;
REVOKE UPDATE, DELETE ON payment_confirmations, followups FROM newwin_app;
GRANT SELECT, INSERT ON payment_confirmations, followups TO newwin_app;

-- ===== A payment leaves pending_confirmation only with a decision, and is reversed only by an approved request =====
CREATE FUNCTION check_payment_status_backed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p payments%ROWTYPE;
BEGIN
  SELECT * INTO p FROM payments WHERE id = NEW.id;
  IF p.status = 'reversed' AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = p.id AND r.status = 'approved') THEN
    RAISE EXCEPTION 'payment % is reversed without an approved reversal request', p.payment_no USING ERRCODE = 'check_violation';
  END IF;
  IF p.payment_mode <> 'cash' AND p.status IN ('posted','rejected')
     AND NOT EXISTS (SELECT 1 FROM payment_confirmations c WHERE c.payment_id = p.id AND c.decision = p.status) THEN
    RAISE EXCEPTION 'payment % (%) is % without an admin confirmation', p.payment_no, p.payment_mode, p.status USING ERRCODE = 'check_violation';
  END IF;
  IF p.payment_mode = 'cash' AND p.status IN ('pending_confirmation','rejected') THEN
    RAISE EXCEPTION 'cash payment % cannot be %', p.payment_no, p.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_payment_status_backed AFTER INSERT OR UPDATE ON payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_status_backed();

-- ===== Reversal requests: decided once, never edited (§19.6) =====
CREATE FUNCTION guard_payment_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'reversal requests are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'requested' THEN
    RAISE EXCEPTION 'reversal request is already %', OLD.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decision_remarks']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decision_remarks']) THEN
    RAISE EXCEPTION 'only the decision of a reversal request may be recorded' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_payment_reversals_guard BEFORE UPDATE OR DELETE ON payment_reversals FOR EACH ROW EXECUTE FUNCTION guard_payment_reversal();

-- ===== Receipts: the number and amounts never change; a receipt is voided once and keeps its number (§19.6, §23.6) =====
CREATE FUNCTION guard_collection_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'receipts are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['generated_document_id','voided_at','void_reason']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['generated_document_id','voided_at','void_reason']) THEN
    RAISE EXCEPTION 'receipt % cannot be changed', OLD.receipt_no USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.voided_at IS NOT NULL AND (NEW.voided_at IS DISTINCT FROM OLD.voided_at OR NEW.void_reason IS DISTINCT FROM OLD.void_reason) THEN
    RAISE EXCEPTION 'receipt % is already void', OLD.receipt_no USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.voided_at IS NULL) <> (NEW.void_reason IS NULL) THEN
    RAISE EXCEPTION 'a void receipt needs a reason' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.generated_document_id IS NOT NULL AND NEW.generated_document_id IS DISTINCT FROM OLD.generated_document_id THEN
    RAISE EXCEPTION 'receipt % already has its document', OLD.receipt_no USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_collection_receipts_guard BEFORE UPDATE OR DELETE ON collection_receipts FOR EACH ROW EXECUTE FUNCTION guard_collection_receipt();

-- ===== Generated documents are retried when the PDF service is unreachable (§19.2 "the job retries") =====
ALTER TABLE generated_documents ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0);
ALTER TABLE generated_documents ADD COLUMN last_attempt_at timestamptz;
COMMENT ON COLUMN generated_documents.attempts IS 'Render attempts so far. A queued document is retried until it is ready or fails for a reason other than reachability.';
CREATE INDEX ix_gendoc_queued ON generated_documents(last_attempt_at) WHERE status = 'queued';
CREATE INDEX ix_gendoc_payment ON generated_documents(payment_id) WHERE payment_id IS NOT NULL;

-- ===== Lookups =====
CREATE INDEX ix_payments_status ON payments(status, received_at) WHERE status = 'pending_confirmation';
CREATE INDEX ix_payments_ref ON payments(transaction_reference) WHERE transaction_reference IS NOT NULL;
CREATE INDEX ix_reversals_status ON payment_reversals(status) WHERE status = 'requested';
