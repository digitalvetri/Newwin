-- NEWWIN_FINAL C-30: every report of the table can be exported. No table or figure changes.
-- Undo: database/migrations/undo/0027_reports.sql.

ALTER TABLE report_exports DROP CONSTRAINT report_exports_report_code_check;
ALTER TABLE report_exports ADD CONSTRAINT report_exports_report_code_check
  CHECK (report_code IN ('daily_collection','weekly_collection','collection_by_agent','collection_by_center','part_paid','promise_to_pay','advance',
    'sales','disbursement','active_loan','closed_loan','loans_by_product','group_report','overdue','followup','savings',
    'financial_summary','income_expenses','expenses_by_category','charges','expenses','customers','enrolment','attendance','salary'));
