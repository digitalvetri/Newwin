\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  org_id uuid;
  admin_role uuid;
  agent_role uuid;
  admin_id uuid;
  branch_id uuid;
  center_id uuid;
  agent_id uuid;
BEGIN
  SELECT id INTO org_id FROM organizations ORDER BY created_at LIMIT 1;
  SELECT id INTO admin_role FROM roles WHERE code='ADMIN';
  SELECT id INTO agent_role FROM roles WHERE code='FIELD_AGENT';

  -- Admin (Welcome@2026 pre-hashed as argon2id)
  SELECT id INTO admin_id FROM users WHERE phone='9000000000';
  IF admin_id IS NULL THEN
    INSERT INTO users (organization_id, full_name, phone, email, password_hash, status)
    VALUES (org_id, 'Admin', '9000000000', 'admin@newwin.local',
            '$argon2id$v=19$m=19456,t=2,p=4$YkYykp5s720eyetnnaFtIQ$9TmWBVZZXjWmGjfbfBgZJx8Ut5YwQTnQmCjN9j9kRNg',
            'active')
    RETURNING id INTO admin_id;
    INSERT INTO user_roles (user_id, role_id) VALUES (admin_id, admin_role);
    RAISE NOTICE 'Admin created: id=%, phone 9000000000, password Welcome@2026', admin_id;
  ELSE
    RAISE NOTICE 'Admin already exists: id=%', admin_id;
  END IF;

  -- Branch
  SELECT id INTO branch_id FROM branches WHERE code='BR-01';
  IF branch_id IS NULL THEN
    INSERT INTO branches (organization_id, code, name, city, district, address)
    VALUES (org_id, 'BR-01', 'Coimbatore Branch', 'Coimbatore', 'Coimbatore',
            'No. 203, 1st Floor, LIG-2, Gandhimanagar, Peelamedu, Coimbatore - 641004')
    RETURNING id INTO branch_id;
    RAISE NOTICE 'Branch created: id=%', branch_id;
  ELSE
    RAISE NOTICE 'Branch already exists: id=%', branch_id;
  END IF;

  -- Center (meets Monday 10:00)
  SELECT id INTO center_id FROM centers WHERE code='C-01';
  IF center_id IS NULL THEN
    INSERT INTO centers (branch_id, code, name, meeting_weekday, meeting_time, meeting_place)
    VALUES (branch_id, 'C-01', 'Ganapathy Center', 1, '10:00', 'Peelamedu community hall')
    RETURNING id INTO center_id;
    RAISE NOTICE 'Center created: id=%', center_id;
  ELSE
    RAISE NOTICE 'Center already exists: id=%', center_id;
  END IF;

  -- Field agent (same password for dev convenience)
  SELECT id INTO agent_id FROM users WHERE phone='9000000001';
  IF agent_id IS NULL THEN
    INSERT INTO users (organization_id, full_name, phone, email, password_hash, status)
    VALUES (org_id, 'Field Agent', '9000000001', NULL,
            '$argon2id$v=19$m=19456,t=2,p=4$YkYykp5s720eyetnnaFtIQ$9TmWBVZZXjWmGjfbfBgZJx8Ut5YwQTnQmCjN9j9kRNg',
            'active')
    RETURNING id INTO agent_id;
    INSERT INTO user_roles (user_id, role_id) VALUES (agent_id, agent_role);
    INSERT INTO agent_profiles (user_id, agent_code, branch_id, joined_on)
      VALUES (agent_id, 'AG-01', branch_id, CURRENT_DATE);
    INSERT INTO agent_assignments (agent_id, center_id, assigned_by, reason)
      VALUES (agent_id, center_id, admin_id, 'Initial assignment');
    RAISE NOTICE 'Field agent created: id=%, phone 9000000001, password Welcome@2026', agent_id;
  ELSE
    RAISE NOTICE 'Field agent already exists: id=%', agent_id;
  END IF;
END $$;

COMMIT;

SELECT 'users' AS what, count(*) AS n FROM users
UNION ALL SELECT 'branches', count(*) FROM branches
UNION ALL SELECT 'centers', count(*) FROM centers
UNION ALL SELECT 'agent_profiles', count(*) FROM agent_profiles;
