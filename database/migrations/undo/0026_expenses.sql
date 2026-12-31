-- Undo of 0026. Lost: who was paid and how, the Admin's decisions, repeating expenses, limits, and the record of
-- exported expense lists. An entry that still waited, or got a no, was never counted, so it is taken out;
-- every counted entry and its correction stays, so the totals of each month stay the same.
ALTER TABLE report_export_results DISABLE TRIGGER USER;
ALTER TABLE report_exports DISABLE TRIGGER USER;
DELETE FROM report_export_results WHERE export_id IN (SELECT id FROM report_exports WHERE report_code = 'expenses');
DELETE FROM report_exports WHERE report_code = 'expenses';
ALTER TABLE report_exports ENABLE TRIGGER USER;
ALTER TABLE report_export_results ENABLE TRIGGER USER;
ALTER TABLE report_exports DROP CONSTRAINT report_exports_report_code_check;
ALTER TABLE report_exports ADD CONSTRAINT report_exports_report_code_check
  CHECK (report_code IN ('daily_collection','active_loan','disbursement','overdue','sales','financial_summary'));

DROP VIEW v_expenses_prepared;
ALTER TABLE expenses DISABLE TRIGGER trg_expenses_append_only;
CREATE TEMP TABLE undo_0026 ON COMMIT DROP AS SELECT id FROM v_expenses WHERE NOT is_counted;
DROP VIEW v_expenses;
DROP TABLE expense_decisions;
DROP FUNCTION check_expense_decision();
DELETE FROM expenses WHERE id IN (SELECT id FROM undo_0026);
ALTER TABLE expenses ENABLE TRIGGER trg_expenses_append_only;
DROP INDEX ix_expenses_category_date;
ALTER TABLE expenses
  DROP COLUMN paid_to, DROP COLUMN payment_mode, DROP COLUMN spent_by, DROP COLUMN needs_ok, DROP COLUMN source, DROP COLUMN source_id,
  DROP COLUMN repeat_id, DROP COLUMN repeat_month;
DROP TABLE expense_repeat_skips;
DROP TABLE expense_repeats;

REVOKE DELETE ON expense_categories FROM newwin_app;
DELETE FROM expense_categories c WHERE c.created_by IS NULL AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.category_id = c.id);
UPDATE expense_categories c SET created_by = (SELECT e.created_by FROM expenses e WHERE e.category_id = c.id ORDER BY e.created_at LIMIT 1) WHERE c.created_by IS NULL;
ALTER TABLE expense_categories DROP COLUMN code, DROP COLUMN monthly_limit, ALTER COLUMN created_by SET NOT NULL;
COMMENT ON COLUMN expense_categories.created_by IS NULL;
COMMENT ON TABLE expense_categories IS 'Expense headings the company chooses (rent, salary, travel...). Deactivated, never deleted.';
