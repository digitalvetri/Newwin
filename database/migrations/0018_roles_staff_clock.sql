-- NEWWIN_FINAL C-12, C-13, C-15: one list of users, roles made by the Admin, no branch limit on a
-- person, a staff code for everybody. Undo: database/migrations/undo/0018_roles_staff_clock.sql.

-- One place in the database that says which business day it is in India.
CREATE FUNCTION business_today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date $$;
COMMENT ON FUNCTION business_today() IS 'The business date (India time). Every date rule in SQL uses it, never now() itself.';
GRANT EXECUTE ON FUNCTION business_today() TO newwin_app;

ALTER TABLE roles DROP CONSTRAINT roles_base_role_check;
ALTER TABLE roles ADD CONSTRAINT roles_base_role_check CHECK (base_role IN ('ADMIN','BRANCH_MANAGER','CREDIT_MANAGER','FIELD_AGENT','CUSTOM'));
ALTER TABLE roles ADD COLUMN sees_all boolean NOT NULL DEFAULT true;
ALTER TABLE roles ADD COLUMN edited_at timestamptz;
ALTER TABLE roles ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE roles ADD COLUMN removed_at timestamptz;
UPDATE roles SET sees_all = false WHERE base_role = 'FIELD_AGENT';
CREATE UNIQUE INDEX ux_roles_name ON roles (lower(name)) WHERE removed_at IS NULL;
COMMENT ON TABLE roles IS 'Admin, Branch Manager and Branch Credit Manager are ready from the start; the Admin edits every role except ADMIN and makes others (base_role CUSTOM).';
COMMENT ON COLUMN roles.sees_all IS 'true: every customer. false: only the customers given to the person.';
COMMENT ON COLUMN roles.removed_at IS 'A removed role is kept for the history of who had it; nobody can be given it.';
GRANT DELETE ON role_permissions TO newwin_app;
COMMENT ON COLUMN roles.edited_at IS 'Set when the Admin changes the ticks; the seeds then leave the role alone.';

-- A person is not tied to a branch any more. users.branch_id stays as a record of the past and is not used.
COMMENT ON COLUMN users.branch_id IS 'Not used since 0018: everyone works in all branches as far as their role allows.';
DROP VIEW v_user_access;
CREATE VIEW v_user_access AS
WITH cover AS (
  SELECT c.user_id, c.id, c.role_id, c.to_date FROM role_covers c
   WHERE c.ended_at IS NULL AND business_today() BETWEEN c.from_date AND c.to_date
)
SELECT ur.user_id, r.id AS role_id, r.code, r.name, r.base_role, r.sees_all, NULL::uuid AS cover_id, NULL::date AS cover_until
  FROM user_roles ur JOIN roles r ON r.id = ur.role_id
 WHERE NOT EXISTS (SELECT 1 FROM cover c WHERE c.user_id = ur.user_id)
UNION ALL
SELECT c.user_id, r.id, r.code, r.name, r.base_role, r.sees_all, c.id, c.to_date
  FROM cover c JOIN roles r ON r.id = c.role_id;
COMMENT ON VIEW v_user_access IS 'Role of each user today: a temporary role that is running, else their own.';
GRANT SELECT ON v_user_access TO newwin_app;

CREATE OR REPLACE VIEW v_overdue_loans AS
SELECT i.loan_id, MIN(i.due_date) AS oldest_unpaid_due_date,
  business_today() - MIN(i.due_date) AS days_overdue,
  SUM(i.total_due - i.principal_paid - i.interest_paid) AS overdue_amount,
  COUNT(*) AS unpaid_instalments
FROM repayment_instalments i
JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
JOIN loans l ON l.id = i.loan_id AND l.status = 'active'
WHERE i.due_date < business_today()
  AND i.principal_paid + i.interest_paid < i.total_due
GROUP BY i.loan_id;

-- C-13: NWE-101, NWE-102 ... in the order people were added. Never changed and never used again.
CREATE SEQUENCE staff_code_seq START 101;
ALTER TABLE users ADD COLUMN staff_code text;
UPDATE users u SET staff_code = 'NWE-' || (100 + o.n) FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM users) o WHERE o.id = u.id;
SELECT setval('staff_code_seq', 101 + (SELECT count(*) FROM users), false);
ALTER TABLE users ALTER COLUMN staff_code SET DEFAULT 'NWE-' || nextval('staff_code_seq'), ALTER COLUMN staff_code SET NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_staff_code_key UNIQUE (staff_code);
GRANT USAGE ON SEQUENCE staff_code_seq TO newwin_app;
CREATE FUNCTION keep_staff_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.staff_code IS DISTINCT FROM OLD.staff_code THEN RAISE EXCEPTION 'A staff code never changes' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_keep_staff_code BEFORE UPDATE OF staff_code ON users FOR EACH ROW EXECUTE FUNCTION keep_staff_code();

ALTER TABLE users
  ADD COLUMN photo_file_id uuid REFERENCES files(id),
  ADD COLUMN address text,
  ADD COLUMN date_of_birth date,
  ADD COLUMN joining_date date,
  ADD COLUMN emergency_contact_name text,
  ADD COLUMN emergency_contact_phone text;
UPDATE users u SET joining_date = ap.joined_on FROM agent_profiles ap WHERE ap.user_id = u.id;

-- Anyone may be the Field Executive of a center, group or customer, not only the old field agents.
ALTER TABLE agent_assignments DROP CONSTRAINT agent_assignments_agent_id_fkey, ADD CONSTRAINT agent_assignments_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES users(id);
ALTER TABLE loan_applications DROP CONSTRAINT loan_applications_agent_id_fkey, ADD CONSTRAINT loan_applications_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES users(id);
ALTER TABLE collection_assignments DROP CONSTRAINT collection_assignments_agent_id_fkey, ADD CONSTRAINT collection_assignments_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES users(id);
ALTER TABLE cash_handovers DROP CONSTRAINT cash_handovers_agent_id_fkey, ADD CONSTRAINT cash_handovers_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES users(id);
COMMENT ON TABLE agent_profiles IS 'Details of field agents from before 0018 (old code and branch). Kept as history; new people get a staff code on users.';

