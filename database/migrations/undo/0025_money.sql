-- Undo of 0025. Savings, payments ahead, charges received at a payout and open requests cannot be kept in the old tables:
-- the undo stops when any of these exist, so no money is lost without anyone noticing.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM savings_ledger) OR EXISTS (SELECT 1 FROM loan_ledger WHERE entry_type IN ('interest_early','interest_early_reversal','fee_received','fee_received_reversal','fee_demand_reversal')) THEN
    RAISE EXCEPTION '0025 cannot be undone: savings, payments ahead or charges are already recorded. Go back to the backup taken before the update instead';
  END IF;
END $$;
CREATE OR REPLACE VIEW v_overdue_loans AS
  SELECT i.loan_id, min(i.due_date) AS oldest_unpaid_due_date, business_today() - min(i.due_date) AS days_overdue,
         sum(i.total_due - i.principal_paid - i.interest_paid) AS overdue_amount, count(*) AS unpaid_instalments
    FROM repayment_instalments i
    JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
    JOIN loans l ON l.id = i.loan_id AND l.status = 'active'
   WHERE i.due_date < business_today() AND i.principal_paid + i.interest_paid < i.total_due
   GROUP BY i.loan_id;
DROP TABLE loan_requests;
DROP FUNCTION guard_loan_request();
DROP INDEX ux_disbursement_reference;
-- Stops here if a transfer was written down twice (a wrong entry, then the right one): the old rule cannot hold both.
CREATE UNIQUE INDEX ux_disb_txn_ref ON disbursement_transactions (transaction_reference) WHERE result = 'successful';
ALTER TABLE disbursements DROP COLUMN reference, DROP COLUMN charges, DROP COLUMN charges_mode, DROP COLUMN upi_id, DROP COLUMN admin_reason;
ALTER TABLE loan_ledger DROP CONSTRAINT loan_ledger_new_kinds;
ALTER TABLE loan_ledger DROP CONSTRAINT loan_ledger_entry_type_check;
ALTER TABLE loan_ledger ADD CONSTRAINT loan_ledger_entry_type_check CHECK (entry_type IN ('disbursement','disbursement_reversal','interest_demand','fee_demand','penalty_demand','payment','payment_reversal','advance_applied','fee_netted','waiver','write_off'));
CREATE OR REPLACE FUNCTION check_payment_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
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
DROP VIEW v_savings;
DROP TABLE savings_ledger;
DROP TABLE savings_returns;
DROP FUNCTION guard_savings_return();
DROP FUNCTION check_savings_balance();
ALTER TABLE payments DROP COLUMN next_payments;
ALTER TABLE loans DROP COLUMN usual_savings;
ALTER TABLE loan_products DROP COLUMN usual_savings;
