-- 0025: savings kept beside the loan (C-02), instalments paid ahead (C-28), payouts one by one with charges received
-- separately (C-27), and the requests the Admin answers. Nothing already posted changes. Undo: undo/0025_money.sql.

-- ---------- What a product and a loan say about savings ----------
ALTER TABLE loan_products ADD COLUMN usual_savings numeric(14,2) NOT NULL DEFAULT 0 CHECK (usual_savings >= 0);
COMMENT ON COLUMN loan_products.usual_savings IS 'Usual savings with each payment. Only for "savings to collect"; paying less is never late.';
ALTER TABLE loans ADD COLUMN usual_savings numeric(14,2) NOT NULL DEFAULT 0 CHECK (usual_savings >= 0);
COMMENT ON COLUMN loans.usual_savings IS 'Copied from the product when the loan was approved.';

ALTER TABLE payments ADD COLUMN next_payments smallint NOT NULL DEFAULT 0 CHECK (next_payments >= 0);
COMMENT ON COLUMN payments.next_payments IS '"Next week too": how many coming instalments this payment also pays. Anything above goes to savings.';

-- ---------- Savings: the borrower's own money, never part of the loan ----------
CREATE TABLE savings_returns (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loan_id       uuid NOT NULL REFERENCES loans(id),
  amount        numeric(14,2) NOT NULL CHECK (amount > 0),
  status        text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','paid')),
  requested_by  uuid NOT NULL REFERENCES users(id),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid REFERENCES users(id),
  decided_at    timestamptz,
  decision_note text CHECK (length(decision_note) <= 500),
  paid_by       uuid REFERENCES users(id),
  paid_at       timestamptz,
  payment_mode  text CHECK (payment_mode IN ('cash','upi','bank_transfer')),
  reference     text CHECK (length(reference) <= 64),
  CHECK (status = 'requested' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decided_by IS DISTINCT FROM requested_by),
  CHECK (status <> 'rejected' OR decision_note IS NOT NULL),
  CHECK (status <> 'paid' OR (paid_by IS NOT NULL AND paid_at IS NOT NULL AND payment_mode IS NOT NULL AND (payment_mode = 'cash' OR reference IS NOT NULL)))
);
CREATE UNIQUE INDEX ux_savings_return_open ON savings_returns (loan_id) WHERE status IN ('requested','approved');
CREATE INDEX ix_savings_returns_status ON savings_returns (status) WHERE status IN ('requested','approved');

CREATE TABLE savings_ledger (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  loan_id           uuid NOT NULL REFERENCES loans(id),
  entry_type        text NOT NULL CHECK (entry_type IN ('collected','collected_reversal','returned')),
  debit             numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit            numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  value_date        date NOT NULL,
  payment_id        uuid REFERENCES payments(id),
  return_id         uuid UNIQUE REFERENCES savings_returns(id),
  reverses_entry_id bigint UNIQUE REFERENCES savings_ledger(id),
  narration         text NOT NULL,
  posted_by         uuid NOT NULL REFERENCES users(id),
  posted_at         timestamptz NOT NULL DEFAULT now(),
  CHECK ((debit > 0) <> (credit > 0)),
  CHECK ((entry_type = 'collected') = (credit > 0)),
  CHECK ((entry_type = 'returned') = (return_id IS NOT NULL)),
  CHECK ((entry_type = 'returned') = (payment_id IS NULL)),
  CHECK ((entry_type = 'collected_reversal') = (reverses_entry_id IS NOT NULL))
);
COMMENT ON TABLE savings_ledger IS 'What a borrower saved with a loan. Append-only; the balance is credit less debit and is never below zero.';
CREATE INDEX ix_savings_loan ON savings_ledger (loan_id, id);
CREATE INDEX ix_savings_payment ON savings_ledger (payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX ix_savings_date ON savings_ledger (value_date);
CREATE TRIGGER trg_savings_ledger_append_only BEFORE DELETE OR UPDATE ON savings_ledger FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE FUNCTION check_savings_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bal numeric;
BEGIN
  SELECT COALESCE(SUM(credit - debit), 0) INTO bal FROM savings_ledger WHERE loan_id = NEW.loan_id;
  IF bal < 0 THEN
    RAISE EXCEPTION 'savings of loan % would be %', NEW.loan_id, bal USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_savings_balance AFTER INSERT ON savings_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_savings_balance();

CREATE FUNCTION guard_savings_return() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'savings returns are never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  IF (OLD.status, NEW.status) NOT IN (('requested','approved'),('requested','rejected'),('approved','paid')) THEN
    RAISE EXCEPTION 'invalid savings return transition % -> %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.loan_id <> OLD.loan_id OR NEW.amount <> OLD.amount OR NEW.requested_by <> OLD.requested_by THEN
    RAISE EXCEPTION 'only the decision and the payment of a savings return may be recorded' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_savings_return_guard BEFORE DELETE OR UPDATE ON savings_returns FOR EACH ROW EXECUTE FUNCTION guard_savings_return();

CREATE VIEW v_savings AS
  SELECT l.id AS loan_id, l.customer_id, coalesce(s.collected, 0)::numeric(14,2) AS collected, coalesce(s.returned, 0)::numeric(14,2) AS returned, coalesce(s.balance, 0)::numeric(14,2) AS balance
    FROM loans l
    LEFT JOIN (SELECT loan_id,
                      sum(credit) - coalesce(sum(debit) FILTER (WHERE entry_type = 'collected_reversal'), 0) AS collected,
                      sum(debit) FILTER (WHERE entry_type = 'returned') AS returned,
                      sum(credit - debit) AS balance
                 FROM savings_ledger GROUP BY loan_id) s ON s.loan_id = l.id;

-- One payment = its loan part + its savings part. The loan part is in the allocations and the loan ledger alike.
CREATE OR REPLACE FUNCTION check_payment_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid; p payments%ROWTYPE; alloc numeric; led numeric; sav numeric; expected numeric;
BEGIN
  pid := CASE WHEN TG_TABLE_NAME = 'payments' THEN (to_jsonb(NEW)->>'id')::uuid ELSE (to_jsonb(NEW)->>'payment_id')::uuid END;
  IF pid IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO p FROM payments WHERE id = pid;
  SELECT COALESCE(SUM(amount),0) INTO alloc FROM payment_allocations WHERE payment_id = pid;
  SELECT COALESCE(SUM(credit - debit),0) INTO led FROM loan_ledger WHERE payment_id = pid AND entry_type IN ('payment','payment_reversal');
  SELECT COALESCE(SUM(credit - debit),0) INTO sav FROM savings_ledger WHERE payment_id = pid;
  expected := CASE WHEN p.status = 'posted' THEN p.amount ELSE 0 END;
  IF alloc <> led OR alloc + sav <> expected THEN
    RAISE EXCEPTION 'payment % out of balance: status %, expected %, allocated %, ledger %, savings %', p.payment_no, p.status, expected, alloc, led, sav USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_savings_payment_balanced AFTER INSERT ON savings_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_balanced();

-- ---------- New kinds of loan ledger entries ----------
-- interest_early: interest of an instalment paid before its day, posted with that payment; its reversal when the payment
-- was a wrong entry. fee_received: a processing or document charge the borrower paid at the payout.
ALTER TABLE loan_ledger DROP CONSTRAINT loan_ledger_entry_type_check;
ALTER TABLE loan_ledger ADD CONSTRAINT loan_ledger_entry_type_check CHECK (entry_type IN (
  'disbursement','disbursement_reversal','interest_demand','interest_early','interest_early_reversal','fee_demand','fee_demand_reversal','fee_received','fee_received_reversal',
  'penalty_demand','payment','payment_reversal','advance_applied','fee_netted','waiver','write_off'));
ALTER TABLE loan_ledger ADD CONSTRAINT loan_ledger_new_kinds CHECK (
  (entry_type NOT IN ('interest_early','interest_early_reversal') OR (component = 'interest' AND instalment_id IS NOT NULL))
  AND (entry_type NOT IN ('fee_received','fee_received_reversal','fee_demand_reversal') OR (component = 'fee' AND disbursement_id IS NOT NULL))
  AND (entry_type NOT IN ('interest_early_reversal','fee_demand_reversal','fee_received_reversal') OR reverses_entry_id IS NOT NULL));

-- ---------- Payouts ----------
ALTER TABLE disbursements
  ADD COLUMN charges jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN charges_mode text CHECK (charges_mode IN ('cash','upi')),
  ADD COLUMN upi_id text CHECK (length(upi_id) <= 100),
  ADD COLUMN admin_reason text CHECK (length(admin_reason) <= 500),
  ADD COLUMN reference text CHECK (length(reference) <= 64);
COMMENT ON COLUMN disbursements.charges IS 'Processing and document charges the borrower paid separately when the money was given.';
COMMENT ON COLUMN disbursements.admin_reason IS 'Why the Admin gave the money instead of the Branch Credit Manager.';

COMMENT ON COLUMN disbursements.reference IS 'Bank or UPI reference of the payout that stands.';
UPDATE disbursements d SET reference = (SELECT x.transaction_reference FROM disbursement_transactions x WHERE x.disbursement_id = d.id AND x.result = 'successful') WHERE d.status = 'successful';
SET CONSTRAINTS ALL IMMEDIATE; -- the checks on payouts run now, so the indexes below can be built
SET CONSTRAINTS ALL DEFERRED;
-- One transfer pays one loan. After a wrong entry is cancelled the same transfer may be written down again, correctly.
DROP INDEX ux_disb_txn_ref;
CREATE UNIQUE INDEX ux_disbursement_reference ON disbursements (reference) WHERE status = 'successful' AND reference IS NOT NULL;

-- A wrong payout entry, or an approved loan the customer no longer wants. The Admin answers.
CREATE TABLE loan_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('wrong_payout','send_back')),
  loan_id         uuid NOT NULL REFERENCES loans(id),
  disbursement_id uuid REFERENCES disbursements(id),
  reason          text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  status          text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected')),
  requested_by    uuid NOT NULL REFERENCES users(id),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid REFERENCES users(id),
  decided_at      timestamptz,
  decision_note   text CHECK (length(decision_note) <= 500),
  CHECK ((kind = 'wrong_payout') = (disbursement_id IS NOT NULL)),
  CHECK (status = 'requested' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decided_by IS DISTINCT FROM requested_by)
);
CREATE UNIQUE INDEX ux_loan_request_open ON loan_requests (loan_id) WHERE status = 'requested';
CREATE FUNCTION guard_loan_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'requests are never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  IF OLD.status <> 'requested' OR (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decision_note']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decision_note']) THEN
    RAISE EXCEPTION 'only the decision of an open request may be recorded' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_loan_request_guard BEFORE DELETE OR UPDATE ON loan_requests FOR EACH ROW EXECUTE FUNCTION guard_loan_request();

-- ---------- What is late ----------
-- C-28: someone whose UPI or bank payment waits to be checked, and covers what is late, is not shown as late.
CREATE OR REPLACE VIEW v_overdue_loans AS
  SELECT i.loan_id, min(i.due_date) AS oldest_unpaid_due_date, business_today() - min(i.due_date) AS days_overdue,
         sum(i.total_due - i.principal_paid - i.interest_paid) AS overdue_amount, count(*) AS unpaid_instalments
    FROM repayment_instalments i
    JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
    JOIN loans l ON l.id = i.loan_id AND l.status = 'active'
   WHERE i.due_date < business_today() AND i.principal_paid + i.interest_paid < i.total_due
   GROUP BY i.loan_id
  HAVING sum(i.total_due - i.principal_paid - i.interest_paid) > coalesce((SELECT sum(p.amount) FROM payments p WHERE p.loan_id = i.loan_id AND p.status = 'pending_confirmation'), 0);

GRANT SELECT, INSERT ON savings_ledger TO newwin_app;
GRANT SELECT, INSERT, UPDATE ON savings_returns, loan_requests TO newwin_app;
GRANT SELECT ON v_savings TO newwin_app;
