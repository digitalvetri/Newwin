-- Migration 0007 (Slice 8): report exports (§22.4, §27.25).
-- Adds; changes nothing in 0001 to 0006. Change request recorded in docs/decisions/0006-reports.md.

-- ===== An export request is a record of who exported what, with which filters (§22.4 "logged") =====
CREATE TABLE report_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_code text NOT NULL CHECK (report_code IN ('daily_collection','active_loan','disbursement','overdue','sales','financial_summary')),
  format text NOT NULL CHECK (format IN ('pdf','xlsx')),
  final boolean NOT NULL,
  filters jsonb NOT NULL,
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE report_exports IS 'One row per export request; never changed. Its outcome is in report_export_results.';
CREATE INDEX ix_report_exports_requested_by ON report_exports (requested_by, requested_at DESC);

-- ===== The outcome: one row when the file is ready or the export failed (none while queued) =====
CREATE TABLE report_export_results (
  export_id uuid PRIMARY KEY REFERENCES report_exports(id),
  status text NOT NULL CHECK (status IN ('ready','failed')),
  file_id uuid REFERENCES files(id),
  row_count integer CHECK (row_count >= 0),
  error_message text,
  finished_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'ready') = (file_id IS NOT NULL AND row_count IS NOT NULL)),
  CHECK (status <> 'failed' OR error_message IS NOT NULL)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['report_exports','report_export_results'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%1$s_append_only BEFORE UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t);
  END LOOP;
END $$;
REVOKE UPDATE, DELETE ON report_exports, report_export_results FROM newwin_app;
GRANT SELECT, INSERT ON report_exports, report_export_results TO newwin_app;
