-- NEWWIN_FINAL C-29: expenses from A to Z. Ready categories with a monthly limit, who was paid and how, the
-- Admin's OK, repeating expenses, and expenses the app writes itself (salary, credit checks).
-- Undo: database/migrations/undo/0026_expenses.sql.

ALTER TABLE expense_categories
  ALTER COLUMN created_by DROP NOT NULL,
  ADD COLUMN code text UNIQUE CHECK (code ~ '^[a-z_]{2,40}$'),
  ADD COLUMN monthly_limit numeric(14,2) CHECK (monthly_limit > 0);
COMMENT ON TABLE expense_categories IS 'Expense headings (rent, salary, travel...). One in use is hidden, never deleted: the foreign keys refuse it.';
COMMENT ON COLUMN expense_categories.created_by IS 'Empty for the categories that are there from the start.';
COMMENT ON COLUMN expense_categories.code IS 'Set for the categories that are there from the start. The app finds "salary" and "credit_check" by it, whatever their name is.';
COMMENT ON COLUMN expense_categories.monthly_limit IS 'For the whole company in one month. Only a warning at 80% and 100%; nothing is refused.';

-- A category the company already made with the same name keeps its row and becomes the ready one.
INSERT INTO expense_categories (name, code) VALUES
  ('Rent', 'rent'), ('Electricity', 'electricity'), ('Water', 'water'), ('Internet and phone', 'internet_phone'),
  ('Salary', 'salary'), ('Travel and fuel', 'travel_fuel'), ('Food', 'food'), ('Stationery and printing', 'stationery_printing'),
  ('Office repair', 'office_repair'), ('Software', 'software'), ('Bank charges', 'bank_charges'),
  ('Credit check charges', 'credit_check'), ('Legal and licence', 'legal_licence'), ('Marketing', 'marketing'),
  ('Staff welfare', 'staff_welfare'), ('Other', 'other')
ON CONFLICT (lower(btrim(name))) DO UPDATE SET code = EXCLUDED.code;

-- An expense that comes back every month. It counts nothing: each month the Admin confirms or skips it.
CREATE TABLE expense_repeats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES expense_categories(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  paid_to text CHECK (length(btrim(paid_to)) BETWEEN 2 AND 120),
  payment_mode text NOT NULL CHECK (payment_mode IN ('cash','bank_transfer','upi')),
  day_of_month integer NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  note text CHECK (length(note) <= 500),
  first_month date NOT NULL CHECK (extract(day FROM first_month) = 1),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE expense_repeats IS 'Repeating expenses such as rent. The entry of a month is prepared by v_expenses_prepared and written to expenses only when the Admin confirms it.';
COMMENT ON COLUMN expense_repeats.first_month IS 'The first month to prepare. Moved to the current month when a stopped one is started again, so the gap is not asked for.';

CREATE TABLE expense_repeat_skips (
  repeat_id uuid NOT NULL REFERENCES expense_repeats(id),
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  skipped_by uuid NOT NULL REFERENCES users(id),
  skipped_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repeat_id, month)
);
COMMENT ON TABLE expense_repeat_skips IS 'Append-only. A month in which a repeating expense was not paid.';
CREATE TRIGGER trg_expense_repeat_skips_append_only BEFORE UPDATE OR DELETE ON expense_repeat_skips FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- Entries made before this change were counted and stay counted. A new row waits unless the app says otherwise.
ALTER TABLE expenses
  ADD COLUMN paid_to text CHECK (length(btrim(paid_to)) BETWEEN 2 AND 120),
  ADD COLUMN payment_mode text CHECK (payment_mode IN ('cash','bank_transfer','upi')),
  ADD COLUMN spent_by uuid REFERENCES users(id),
  ADD COLUMN needs_ok boolean NOT NULL DEFAULT false,
  ADD COLUMN source text CHECK (source IN ('salary','credit_check')),
  ADD COLUMN source_id uuid,
  ADD COLUMN repeat_id uuid REFERENCES expense_repeats(id),
  ADD COLUMN repeat_month date CHECK (extract(day FROM repeat_month) = 1),
  ADD CONSTRAINT expenses_source_both CHECK ((source IS NULL) = (source_id IS NULL)),
  ADD CONSTRAINT expenses_repeat_both CHECK ((repeat_id IS NULL) = (repeat_month IS NULL)),
  ADD CONSTRAINT expenses_source_once UNIQUE (source, source_id),
  ADD CONSTRAINT expenses_repeat_once UNIQUE (repeat_id, repeat_month);
ALTER TABLE expenses ALTER COLUMN needs_ok SET DEFAULT true;
COMMENT ON COLUMN expenses.needs_ok IS 'Entered by someone who is not the Admin: counted only after the Admin''s OK in expense_decisions.';
COMMENT ON COLUMN expenses.source IS 'Written by the app itself, once: a paid salary or a paid credit check.';
CREATE INDEX ix_expenses_category_date ON expenses (category_id, expense_date);

CREATE TABLE expense_decisions (
  expense_id uuid PRIMARY KEY REFERENCES expenses(id),
  decision text NOT NULL CHECK (decision IN ('approved','rejected')),
  reason text CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  decided_by uuid NOT NULL REFERENCES users(id),
  decided_at timestamptz NOT NULL DEFAULT now(),
  CHECK (decision = 'approved' OR reason IS NOT NULL)
);
COMMENT ON TABLE expense_decisions IS 'Append-only. The Admin''s OK, or no with a reason, for one expense.';
CREATE TRIGGER trg_expense_decisions_append_only BEFORE UPDATE OR DELETE ON expense_decisions FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE FUNCTION check_expense_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM expenses WHERE id = NEW.expense_id AND needs_ok AND created_by <> NEW.decided_by) THEN
    RAISE EXCEPTION 'expense % does not wait for the OK of this person', NEW.expense_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_expense_decision_check BEFORE INSERT ON expense_decisions FOR EACH ROW EXECUTE FUNCTION check_expense_decision();

CREATE VIEW v_expenses AS
SELECT e.*, (NOT e.needs_ok OR d.decision IS NOT DISTINCT FROM 'approved') AS is_counted,
       CASE WHEN e.reverses_expense_id IS NOT NULL THEN 'correction'
            WHEN e.needs_ok AND d.decision IS NULL THEN 'waiting'
            WHEN d.decision = 'rejected' THEN 'rejected'
            WHEN r.id IS NOT NULL THEN 'wrong_entry'
            ELSE 'counted' END AS status,
       d.reason AS decision_reason, d.decided_by, d.decided_at
  FROM expenses e
  LEFT JOIN expense_decisions d ON d.expense_id = e.id
  LEFT JOIN expenses r ON r.reverses_expense_id = e.id;
COMMENT ON VIEW v_expenses IS 'Every entry with its status. Only is_counted rows are in a total; a wrong entry and its correction are both counted and come to nothing.';

CREATE VIEW v_expenses_prepared AS
SELECT p.id AS repeat_id, m.month::date AS month,
       (m.month + make_interval(days => least(p.day_of_month, extract(day FROM m.month + interval '1 month' - interval '1 day')::int) - 1))::date AS due_on,
       p.category_id, p.branch_id, p.amount, p.paid_to, p.payment_mode, p.note
  FROM expense_repeats p
 CROSS JOIN LATERAL generate_series(p.first_month::timestamp, date_trunc('month', business_today()::timestamp), interval '1 month') AS m(month)
 WHERE p.is_active
   AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.repeat_id = p.id AND e.repeat_month = m.month::date)
   AND NOT EXISTS (SELECT 1 FROM expense_repeat_skips s WHERE s.repeat_id = p.id AND s.month = m.month::date);
COMMENT ON VIEW v_expenses_prepared IS 'Entries of repeating expenses that wait for the Admin. Not counted anywhere.';

GRANT DELETE ON expense_categories TO newwin_app;
GRANT SELECT, INSERT, UPDATE ON expense_repeats TO newwin_app;
GRANT SELECT, INSERT ON expense_repeat_skips, expense_decisions TO newwin_app;
GRANT SELECT ON v_expenses, v_expenses_prepared TO newwin_app;

ALTER TABLE report_exports DROP CONSTRAINT report_exports_report_code_check;
ALTER TABLE report_exports ADD CONSTRAINT report_exports_report_code_check
  CHECK (report_code IN ('daily_collection','active_loan','disbursement','overdue','sales','financial_summary','expenses'));
