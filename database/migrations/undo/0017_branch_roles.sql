-- Undo of 0017_branch_roles.sql. Run with the version of the code from before it:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/undo/0017_branch_roles.sql
-- It stops, changing nothing, while a person still holds one of the new roles or an application has
-- no field agent, because the older code cannot show those. Payments and ledger rows are not touched.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.base_role IN ('BRANCH_MANAGER','CREDIT_MANAGER')) THEN
    RAISE EXCEPTION 'Give every Branch Manager and Credit Manager another role first';
  END IF;
  IF EXISTS (SELECT 1 FROM loan_applications WHERE agent_id IS NULL) THEN
    RAISE EXCEPTION 'Some applications have no field agent; choose one for each first';
  END IF;
END $$;
ALTER TABLE payments DROP COLUMN recorded_role;
ALTER TABLE loan_applications DROP COLUMN created_by;
ALTER TABLE loan_applications ALTER COLUMN agent_id SET NOT NULL;
DROP VIEW v_user_access;
DROP TABLE role_covers;
ALTER TABLE users DROP COLUMN branch_id;
DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE base_role IN ('BRANCH_MANAGER','CREDIT_MANAGER'));
DELETE FROM roles WHERE base_role IN ('BRANCH_MANAGER','CREDIT_MANAGER');
ALTER TABLE roles DROP CONSTRAINT roles_base_role_check;
ALTER TABLE roles ADD CONSTRAINT roles_base_role_check CHECK (base_role IN ('ADMIN','FIELD_AGENT'));
COMMENT ON TABLE roles IS 'ADMIN and FIELD_AGENT are seeded. Extra roles are named permission bundles built on one of the two.';
-- Permissions that only the newer code knows.
DELETE FROM role_permissions WHERE permission_code = 'expense.correct';
DELETE FROM permissions WHERE code = 'expense.correct';
DELETE FROM migrations.applied WHERE version = '0017';
