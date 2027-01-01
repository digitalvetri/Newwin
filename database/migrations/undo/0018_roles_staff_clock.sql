-- Undo of 0018_roles_staff_clock.sql. Run with the version of the code from before it:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f database/migrations/undo/0018_roles_staff_clock.sql
-- It stops, changing nothing, while a person holds a role made by the Admin, or while somebody who
-- was never a field agent is the Field Executive of a record: the older code cannot show those.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.base_role = 'CUSTOM')
     OR EXISTS (SELECT 1 FROM role_covers c JOIN roles r ON r.id = c.role_id WHERE r.base_role = 'CUSTOM') THEN
    RAISE EXCEPTION 'Give everyone with a role made by the Admin one of the first four roles first';
  END IF;
  IF EXISTS (SELECT agent_id FROM agent_assignments UNION SELECT agent_id FROM collection_assignments UNION SELECT agent_id FROM cash_handovers UNION SELECT agent_id FROM loan_applications WHERE agent_id IS NOT NULL
             EXCEPT SELECT user_id FROM agent_profiles) THEN
    RAISE EXCEPTION 'Some records are given to a person who was not a field agent; give them to a field agent first';
  END IF;
END $$;
ALTER TABLE agent_assignments DROP CONSTRAINT agent_assignments_agent_id_fkey, ADD CONSTRAINT agent_assignments_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agent_profiles(user_id);
ALTER TABLE loan_applications DROP CONSTRAINT loan_applications_agent_id_fkey, ADD CONSTRAINT loan_applications_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agent_profiles(user_id);
ALTER TABLE collection_assignments DROP CONSTRAINT collection_assignments_agent_id_fkey, ADD CONSTRAINT collection_assignments_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agent_profiles(user_id);
ALTER TABLE cash_handovers DROP CONSTRAINT cash_handovers_agent_id_fkey, ADD CONSTRAINT cash_handovers_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agent_profiles(user_id);
COMMENT ON TABLE agent_profiles IS 'Field-agent details. cash_limit stays NULL until the company sets a policy.';
DROP TRIGGER trg_keep_staff_code ON users;
DROP FUNCTION keep_staff_code();
ALTER TABLE users DROP COLUMN photo_file_id, DROP COLUMN address, DROP COLUMN date_of_birth, DROP COLUMN joining_date,
  DROP COLUMN emergency_contact_name, DROP COLUMN emergency_contact_phone, DROP COLUMN staff_code;
DROP SEQUENCE staff_code_seq;
CREATE OR REPLACE VIEW v_overdue_loans AS
SELECT i.loan_id, MIN(i.due_date) AS oldest_unpaid_due_date,
  (now() AT TIME ZONE 'Asia/Kolkata')::date - MIN(i.due_date) AS days_overdue,
  SUM(i.total_due - i.principal_paid - i.interest_paid) AS overdue_amount,
  COUNT(*) AS unpaid_instalments
FROM repayment_instalments i
JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
JOIN loans l ON l.id = i.loan_id AND l.status = 'active'
WHERE i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date
  AND i.principal_paid + i.interest_paid < i.total_due
GROUP BY i.loan_id;
DROP VIEW v_user_access;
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
COMMENT ON COLUMN users.branch_id IS 'Branch of a Branch Manager or Credit Manager, who see only that branch. NULL for every other role.';
REVOKE DELETE ON role_permissions FROM newwin_app;
DROP INDEX ux_roles_name;
DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE base_role = 'CUSTOM');
DELETE FROM roles WHERE base_role = 'CUSTOM';
ALTER TABLE roles DROP COLUMN sees_all, DROP COLUMN edited_at, DROP COLUMN created_at, DROP COLUMN removed_at;
ALTER TABLE roles DROP CONSTRAINT roles_base_role_check;
ALTER TABLE roles ADD CONSTRAINT roles_base_role_check CHECK (base_role IN ('ADMIN','BRANCH_MANAGER','CREDIT_MANAGER','FIELD_AGENT'));
COMMENT ON TABLE roles IS 'ADMIN, BRANCH_MANAGER, CREDIT_MANAGER and FIELD_AGENT are seeded. Extra roles are named permission bundles built on one of the four.';
DROP FUNCTION business_today();
-- Permissions that only the newer code knows.
DELETE FROM role_permissions WHERE permission_code IN ('verification.paid','customer.mobile','customer.branch','center.manage','approval.read','disbursement.edit','expense.approve','report.export','grt.read','grt.write','grt.done','attendance.read','attendance.all','attendance.correct');
DELETE FROM permissions WHERE code IN ('verification.paid','customer.mobile','customer.branch','center.manage','approval.read','disbursement.edit','expense.approve','report.export','grt.read','grt.write','grt.done','attendance.read','attendance.all','attendance.correct');
DELETE FROM migrations.applied WHERE version = '0018';
