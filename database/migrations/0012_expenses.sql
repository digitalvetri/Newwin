-- Decision 0014: expenses, so the office can see a monthly profit and loss.
-- Holidays are no longer used (the table stays, unused; nothing reads it).

CREATE TABLE expense_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 60),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_expense_category_name ON expense_categories (lower(btrim(name)));
COMMENT ON TABLE expense_categories IS 'Expense headings the company chooses (rent, salary, travel...). Deactivated, never deleted.';

CREATE TABLE expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id uuid NOT NULL REFERENCES branches(id),
  category_id uuid NOT NULL REFERENCES expense_categories(id),
  expense_date date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  note text CHECK (note IS NULL OR length(note) <= 500),
  receipt_file_id uuid REFERENCES files(id),
  reverses_expense_id uuid UNIQUE REFERENCES expenses(id),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((amount < 0) = (reverses_expense_id IS NOT NULL)),
  CHECK (reverses_expense_id IS NULL OR note IS NOT NULL)
);
COMMENT ON TABLE expenses IS 'Append-only. A mistake is corrected by a reversing row (negative amount, reason in note), never by an edit.';
CREATE INDEX ix_expenses_date_branch ON expenses (expense_date, branch_id);
CREATE TRIGGER trg_expenses_append_only BEFORE UPDATE OR DELETE ON expenses FOR EACH ROW EXECUTE FUNCTION forbid_change();

GRANT SELECT, INSERT, UPDATE ON expense_categories TO newwin_app;
GRANT SELECT, INSERT ON expenses TO newwin_app;

-- Decision 0014: the company uses two documents only, the loan application and the loan card.
-- Any other template that is active is retired, so it is no longer printed. Drafts stay drafts
-- (a draft is never printed by the automatic document jobs). Rows are kept, never deleted.
UPDATE document_templates SET status = 'retired'
 WHERE status = 'active' AND code NOT IN ('INCOME_GEN_APPLICATION', 'LOAN_CARD', 'TAMIL_RENDER_CHECK');
