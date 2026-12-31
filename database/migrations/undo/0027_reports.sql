-- Undo of 0027. Lost: the record of exports of the reports that came with C-30. No figure changes.
ALTER TABLE report_export_results DISABLE TRIGGER USER;
ALTER TABLE report_exports DISABLE TRIGGER USER;
CREATE TEMP TABLE undo_0027 ON COMMIT DROP AS SELECT id FROM report_exports
 WHERE report_code NOT IN ('daily_collection','active_loan','disbursement','overdue','sales','financial_summary','expenses');
DELETE FROM report_export_results WHERE export_id IN (SELECT id FROM undo_0027);
DELETE FROM report_exports WHERE id IN (SELECT id FROM undo_0027);
ALTER TABLE report_exports ENABLE TRIGGER USER;
ALTER TABLE report_export_results ENABLE TRIGGER USER;
ALTER TABLE report_exports DROP CONSTRAINT report_exports_report_code_check;
ALTER TABLE report_exports ADD CONSTRAINT report_exports_report_code_check
  CHECK (report_code IN ('daily_collection','active_loan','disbursement','overdue','sales','financial_summary','expenses'));
