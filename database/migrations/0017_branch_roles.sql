-- Three office roles (fix list 31 Dec 2026, A7): Admin, Branch Manager, Branch Credit Manager.
-- Field agents stay as they are. Undo: database/migrations/undo/0017_branch_roles.sql.

ALTER TABLE roles DROP CONSTRAINT roles_base_role_check;
ALTER TABLE roles ADD CONSTRAINT roles_base_role_check CHECK (base_role IN ('ADMIN','BRANCH_MANAGER','CREDIT_MANAGER','FIELD_AGENT'));
COMMENT ON TABLE roles IS 'ADMIN, BRANCH_MANAGER, CREDIT_MANAGER and FIELD_AGENT are seeded. Extra roles are named permission bundles built on one of the four.';

-- The one branch a Branch Manager or Credit Manager belongs to. NULL for admins; agents keep theirs in agent_profiles.
ALTER TABLE users ADD COLUMN branch_id uuid REFERENCES branches(id);
COMMENT ON COLUMN users.branch_id IS 'Branch of a Branch Manager or Credit Manager, who see only that branch. NULL for every other role.';

-- Rule 5: someone is on leave and another person holds their role for some days. While it runs it
-- replaces that person's own role. The row is kept; ending early only fills ended_at and ended_by.
CREATE TABLE role_covers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  role_id uuid NOT NULL REFERENCES roles(id),
  branch_id uuid REFERENCES branches(id),
  from_date date NOT NULL,
  to_date date NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) >= 3),
  granted_by uuid NOT NULL REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  ended_by uuid REFERENCES users(id),
  CHECK (to_date >= from_date),
  CHECK (user_id <> granted_by),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
COMMENT ON TABLE role_covers IS 'Temporary roles: from_date to to_date, both days included (India time).';
CREATE INDEX ix_role_covers_user ON role_covers(user_id, from_date, to_date) WHERE ended_at IS NULL;
GRANT SELECT, INSERT, UPDATE ON role_covers TO newwin_app;

-- The one place that says which role and branch a person has today.
CREATE VIEW v_user_access AS
WITH cover AS (
  SELECT c.user_id, c.id, c.role_id, c.branch_id, c.to_date FROM role_covers c
   WHERE c.ended_at IS NULL AND (now() AT TIME ZONE 'Asia/Kolkata')::date BETWEEN c.from_date AND c.to_date
)
SELECT ur.user_id, r.id AS role_id, r.code, r.name, r.base_role,
       CASE WHEN r.base_role IN ('BRANCH_MANAGER','CREDIT_MANAGER') THEN u.branch_id END AS branch_id,
       NULL::uuid AS cover_id, NULL::date AS cover_until
  FROM user_roles ur JOIN roles r ON r.id = ur.role_id JOIN users u ON u.id = ur.user_id
 WHERE NOT EXISTS (SELECT 1 FROM cover c WHERE c.user_id = ur.user_id)
UNION ALL
SELECT c.user_id, r.id, r.code, r.name, r.base_role,
       CASE WHEN r.base_role IN ('BRANCH_MANAGER','CREDIT_MANAGER') THEN c.branch_id END,
       c.id, c.to_date
  FROM cover c JOIN roles r ON r.id = c.role_id;
COMMENT ON VIEW v_user_access IS 'Role and branch of each user today: a temporary role that is running, else their own.';
GRANT SELECT ON v_user_access TO newwin_app;

-- A Branch Manager's application needs no field agent; and who created it is kept (approver must differ).
ALTER TABLE loan_applications ALTER COLUMN agent_id DROP NOT NULL;
ALTER TABLE loan_applications ADD COLUMN created_by uuid REFERENCES users(id);
UPDATE loan_applications a SET created_by =
  (SELECT x.actor_id FROM audit_logs x WHERE x.entity_type = 'application' AND x.entity_id = a.id::text AND x.action = 'application.create' ORDER BY x.id LIMIT 1);
COMMENT ON COLUMN loan_applications.created_by IS 'NULL only when an application from before 0017 has no audit entry saying who created it.';

-- The role the recorder held at that moment decides who confirms a UPI or bank payment (R-06).
-- NULL on payments from before this change; those rows are not touched.
ALTER TABLE payments ADD COLUMN recorded_role text CHECK (recorded_role IN ('ADMIN','BRANCH_MANAGER','CREDIT_MANAGER','FIELD_AGENT'));
COMMENT ON COLUMN payments.recorded_role IS 'Base role of collected_by when the payment was recorded. NULL before 0017.';
