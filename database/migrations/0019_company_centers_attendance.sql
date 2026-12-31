-- NEWWIN_FINAL C-09, C-10, C-13, C-15, C-18: company details the Admin fills in, branches and centers
-- with their own names, one Field Executive for each center, attendance.
-- Undo: database/migrations/undo/0019_company_centers_attendance.sql.

-- ----- C-10 company details -----
ALTER TABLE organizations DROP CONSTRAINT organizations_entity_type_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_entity_type_check
  CHECK (entity_type IN ('unconfirmed','company','nbfc_mfi','nbfc_other','section_8','society','trust','partnership','proprietorship','other'));
ALTER TABLE organizations
  ADD COLUMN registration_no text,
  ADD COLUMN registered_on date,
  ADD COLUMN rbi_registered_on date,
  ADD COLUMN rbi_file_id uuid REFERENCES files(id),
  ADD COLUMN tn_mle_registered_on date,
  ADD COLUMN tn_mle_file_id uuid REFERENCES files(id),
  ADD COLUMN other_licence_name text,
  ADD COLUMN other_licence_no text,
  ADD COLUMN other_licence_valid_until date,
  ADD COLUMN other_licence_file_id uuid REFERENCES files(id),
  ADD COLUMN registered_address text,
  ADD COLUMN office_address text,
  ADD COLUMN phone text,
  ADD COLUMN whatsapp text,
  ADD COLUMN email text,
  ADD COLUMN website text,
  ADD COLUMN grievance_name text,
  ADD COLUMN grievance_phone text,
  ADD COLUMN grievance_email text,
  ADD COLUMN gst_no text,
  ADD COLUMN pan_no text,
  ADD COLUMN receipt_note text,
  ADD COLUMN payment_qr_file_id uuid REFERENCES files(id),
  ADD COLUMN filled_in_at timestamptz;
COMMENT ON COLUMN organizations.filled_in_at IS 'Set the first time the Admin saves the page with every required field. Until then production prints no company paper.';
COMMENT ON COLUMN organizations.payment_qr_file_id IS 'The original payment QR of the company, uploaded by the Admin. It is never drawn by the app.';
-- The lender name and number that were system settings, where someone had set and confirmed them.
UPDATE organizations o SET legal_name = s.value #>> '{}' FROM settings s
 WHERE s.key = 'lender_legal_name' AND s.is_confirmed AND jsonb_typeof(s.value) = 'string' AND o.legal_name = 'TBD' AND o.id = (SELECT id FROM organizations ORDER BY created_at LIMIT 1);
UPDATE organizations o SET rbi_registration_no = s.value #>> '{}' FROM settings s
 WHERE s.key = 'lender_registration_no' AND s.is_confirmed AND jsonb_typeof(s.value) = 'string' AND o.rbi_registration_no IS NULL AND o.id = (SELECT id FROM organizations ORDER BY created_at LIMIT 1);

-- ----- C-09 branches and centers -----
ALTER TABLE branches ALTER COLUMN city DROP NOT NULL;
-- Two rows with one name get their code behind it, so the name can be unique from now on.
UPDATE branches b SET name = b.name || ' (' || b.code || ')' WHERE EXISTS (SELECT 1 FROM branches x WHERE x.organization_id = b.organization_id AND lower(x.name) = lower(b.name) AND x.id < b.id);
UPDATE centers c SET name = c.name || ' (' || c.code || ')' WHERE EXISTS (SELECT 1 FROM centers x WHERE x.branch_id = c.branch_id AND lower(x.name) = lower(c.name) AND x.id < c.id);
CREATE UNIQUE INDEX ux_branches_name ON branches (organization_id, lower(name));
CREATE UNIQUE INDEX ux_branches_code ON branches (organization_id, lower(code));
CREATE UNIQUE INDEX ux_centers_name ON centers (branch_id, lower(name));
ALTER TABLE centers
  ADD COLUMN first_meeting_on date,
  ADD COLUMN location_accuracy_m numeric(8,1),
  ADD COLUMN location_address text,
  ADD COLUMN location_at timestamptz,
  ADD COLUMN location_by uuid REFERENCES users(id),
  ADD COLUMN leader_customer_id uuid REFERENCES customers(id),
  ADD COLUMN created_by uuid REFERENCES users(id);
COMMENT ON COLUMN centers.leader_customer_id IS 'The center leader: one member for the whole center (C-20).';
INSERT INTO number_sequences (scope, prefix, last_value, pad_length)
SELECT 'center', 'CEN-', coalesce(max(substring(code FROM '^CEN-(\d{1,9})$')::bigint), 0), 4 FROM centers;

-- ----- C-15 the Field Executive comes from the center -----
-- Nobody loses a customer they see today. (1) A customer in a center served by someone else, seen so
-- far only because this person registered them, is now given to that person by name.
INSERT INTO agent_assignments (agent_id, customer_id, assigned_by, reason, effective_from)
SELECT c.created_by, c.id, c.created_by, '0019: kept with the person who registered the customer', now()
  FROM customers c JOIN user_roles ur ON ur.user_id = c.created_by JOIN roles r ON r.id = ur.role_id AND NOT r.sees_all
 WHERE c.center_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM agent_assignments a WHERE a.center_id = c.center_id AND a.effective_to IS NULL AND a.agent_id <> c.created_by)
   AND NOT EXISTS (SELECT 1 FROM agent_assignments a WHERE a.center_id = c.center_id AND a.effective_to IS NULL AND a.agent_id = c.created_by)
   AND NOT EXISTS (SELECT 1 FROM agent_assignments a WHERE a.customer_id = c.id AND a.effective_to IS NULL);
-- (2) A center nobody serves, whose customers all have the same person: that person now has the center.
CREATE TEMP TABLE moved_0019 ON COMMIT DROP AS
SELECT c.center_id, min(a.agent_id::text)::uuid AS agent_id
  FROM customers c LEFT JOIN agent_assignments a ON a.customer_id = c.id AND a.effective_to IS NULL
 WHERE c.center_id IS NOT NULL AND c.status NOT IN ('merged')
   AND NOT EXISTS (SELECT 1 FROM agent_assignments x WHERE x.center_id = c.center_id AND x.effective_to IS NULL)
 GROUP BY c.center_id HAVING count(DISTINCT a.agent_id) = 1 AND count(a.agent_id) = count(*);
INSERT INTO agent_assignments (agent_id, center_id, assigned_by, reason, effective_from) SELECT agent_id, center_id, agent_id, '0019: moved from the customers to the center', now() FROM moved_0019;
UPDATE agent_assignments a SET effective_to = now() FROM moved_0019 m, customers c WHERE a.customer_id = c.id AND c.center_id = m.center_id AND a.agent_id = m.agent_id AND a.effective_to IS NULL;

-- ----- C-13 attendance -----
CREATE TABLE attendance_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  work_date date NOT NULL,
  check_in_at timestamptz,
  check_in_lat numeric(9,6),
  check_in_lng numeric(9,6),
  check_in_accuracy_m numeric(8,1),
  check_out_at timestamptz,
  check_out_lat numeric(9,6),
  check_out_lng numeric(9,6),
  check_out_accuracy_m numeric(8,1),
  marked_as text CHECK (marked_as IN ('present','half_day','absent','leave')),
  corrected_by uuid REFERENCES users(id),
  corrected_at timestamptz,
  correction_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, work_date),
  CHECK (check_out_at IS NULL OR (check_in_at IS NOT NULL AND check_out_at >= check_in_at)),
  CHECK (corrected_by IS NULL OR correction_reason IS NOT NULL)
);
CREATE INDEX ix_attendance_date ON attendance_days (work_date);
COMMENT ON TABLE attendance_days IS 'One check in and one check out a day for each person, with the place only at that moment. marked_as is a correction by the Admin; old and new values are in audit_logs.';
CREATE TABLE attendance_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  valid_from date NOT NULL UNIQUE,
  office_start time NOT NULL,
  late_minutes integer NOT NULL CHECK (late_minutes BETWEEN 0 AND 480),
  full_day_hours numeric(4,2) NOT NULL CHECK (full_day_hours > 0 AND full_day_hours <= 24),
  half_day_hours numeric(4,2) NOT NULL CHECK (half_day_hours > 0),
  weekly_off smallint[] NOT NULL,
  set_by uuid NOT NULL REFERENCES users(id),
  set_at timestamptz NOT NULL DEFAULT now(),
  CHECK (half_day_hours < full_day_hours)
);
COMMENT ON TABLE attendance_rules IS 'Office times, each from a date on, so an old month keeps the rule it had. weekly_off: 0 = Sunday to 6 = Saturday. No row: only times are shown.';
ALTER TABLE holidays ADD COLUMN created_by uuid REFERENCES users(id);
GRANT SELECT, INSERT, UPDATE ON attendance_days, attendance_rules TO newwin_app;
GRANT SELECT, INSERT, DELETE ON holidays TO newwin_app;
