-- NEWWIN_FINAL C-31: salary of each person with the month it applies from, advances, the paid months and their
-- pay slips. A month that is not paid is worked out fresh from Attendance each time; only paid months are kept.
-- Undo: database/migrations/undo/0024_salary.sql.

CREATE TABLE salary_rates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  valid_from date NOT NULL CHECK (extract(day FROM valid_from) = 1),
  monthly_salary numeric(14,2) NOT NULL CHECK (monthly_salary > 0),
  allowances numeric(14,2) NOT NULL DEFAULT 0 CHECK (allowances >= 0),
  deductions numeric(14,2) NOT NULL DEFAULT 0 CHECK (deductions >= 0),
  pf numeric(14,2) CHECK (pf > 0),
  esi numeric(14,2) CHECK (esi > 0),
  professional_tax numeric(14,2) CHECK (professional_tax > 0),
  leave_paid boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_salary_rates_user ON salary_rates (user_id, valid_from DESC, id DESC);
COMMENT ON TABLE salary_rates IS 'Append-only. The salary of a person from a month on; for the same month the newest row counts. pf, esi, professional_tax: null means off. The app never decides whether they apply.';

CREATE TABLE salary_advances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  given_on date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  mode text NOT NULL CHECK (mode IN ('cash','upi','bank')),
  note text CHECK (length(note) <= 500),
  cancels_id uuid UNIQUE REFERENCES salary_advances(id),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((amount < 0) = (cancels_id IS NOT NULL)),
  CHECK (cancels_id IS NULL OR note IS NOT NULL)
);
CREATE INDEX ix_salary_advances_user ON salary_advances (user_id, given_on);
COMMENT ON TABLE salary_advances IS 'Append-only. Money given before the salary. A wrong one is cancelled by an opposite row with the reason in note.';

CREATE TABLE salary_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  user_id uuid NOT NULL REFERENCES users(id),
  paid_days numeric(3,1) CHECK (paid_days BETWEEN 0 AND 31 AND paid_days * 2 = trunc(paid_days * 2)),
  advance numeric(14,2) CHECK (advance >= 0),
  correction numeric(14,2) NOT NULL DEFAULT 0,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_salary_changes ON salary_changes (month, user_id, id DESC);
COMMENT ON TABLE salary_changes IS 'Append-only. What the Admin set by hand for one person in one month; the newest row counts. null: as worked out.';

CREATE TABLE salary_months (
  month date PRIMARY KEY CHECK (extract(day FROM month) = 1),
  paid_on date NOT NULL CHECK (paid_on >= month),
  mode text NOT NULL CHECK (mode IN ('cash','upi','bank')),
  branch_id uuid NOT NULL REFERENCES branches(id),
  company_name text NOT NULL,
  company_address text,
  paid_by uuid NOT NULL REFERENCES users(id),
  paid_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE salary_months IS 'Append-only. A row means the month is paid and locked. The company name and address are kept as the pay slips show them.';

CREATE TABLE salary_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month date NOT NULL REFERENCES salary_months(month),
  user_id uuid NOT NULL REFERENCES users(id),
  staff_code text NOT NULL,
  full_name text NOT NULL,
  role_name text NOT NULL,
  days_in_month smallint NOT NULL CHECK (days_in_month BETWEEN 28 AND 31),
  paid_days numeric(3,1) NOT NULL CHECK (paid_days BETWEEN 0 AND days_in_month),
  leave_days numeric(3,1) NOT NULL CHECK (leave_days >= 0),
  absent_days numeric(3,1) NOT NULL CHECK (absent_days >= 0),
  monthly_salary numeric(14,2) NOT NULL CHECK (monthly_salary > 0),
  salary numeric(14,2) NOT NULL,
  allowances numeric(14,2) NOT NULL CHECK (allowances >= 0),
  correction numeric(14,2) NOT NULL,
  advance numeric(14,2) NOT NULL CHECK (advance >= 0),
  deductions numeric(14,2) NOT NULL CHECK (deductions >= 0),
  pf numeric(14,2) NOT NULL CHECK (pf >= 0),
  esi numeric(14,2) NOT NULL CHECK (esi >= 0),
  professional_tax numeric(14,2) NOT NULL CHECK (professional_tax >= 0),
  net_pay numeric(14,2) NOT NULL CHECK (net_pay >= 0),
  change_reason text,
  expense_id uuid UNIQUE REFERENCES expenses(id),
  UNIQUE (month, user_id),
  CONSTRAINT salary_for_paid_days CHECK (salary = round(monthly_salary * paid_days / days_in_month)),
  CONSTRAINT net_pay_adds_up CHECK (net_pay = salary + allowances + correction - advance - deductions - pf - esi - professional_tax)
);
CREATE INDEX ix_salary_lines_user ON salary_lines (user_id, month DESC);
COMMENT ON TABLE salary_lines IS 'Append-only. One pay slip: the figures, name and role as they were when the month was paid. Its expense is the net pay and the advance taken back: the money the person really got.';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['salary_rates','salary_advances','salary_changes','salary_months','salary_lines'] LOOP
    EXECUTE format('CREATE TRIGGER trg_%1$s_append_only BEFORE UPDATE OR DELETE ON %1$I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO newwin_app', t);
  END LOOP;
END $$;
