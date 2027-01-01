-- NEWWIN_FINAL C-18 to C-23: a loan is filled in on one page and saved as it is typed; every member has an
-- own number of payments and purpose; one center leader for a center; CGT, then GRT, before the approval.
-- Undo: database/migrations/undo/0022_sales.sql.

-- ----- C-21 each member's own number of payments and purpose -----
ALTER TABLE application_members ADD COLUMN tenure_weeks smallint CHECK (tenure_weeks > 0), ADD COLUMN purpose text, ADD COLUMN sanctioned_tenure_weeks smallint CHECK (sanctioned_tenure_weeks > 0);
UPDATE application_members m SET tenure_weeks = a.tenure_weeks, purpose = a.purpose,
       sanctioned_tenure_weeks = CASE WHEN m.member_status = 'approved' THEN (SELECT p.sanctioned_tenure_weeks FROM approvals p WHERE p.application_id = a.id) END
  FROM loan_applications a WHERE a.id = m.application_id;
ALTER TABLE application_members ALTER COLUMN tenure_weeks SET NOT NULL, ALTER COLUMN purpose SET NOT NULL;
COMMENT ON COLUMN application_members.tenure_weeks IS 'Number of payments this member asks for. The one of loan_applications is the longest of the group, for showing.';

-- ----- C-20 the center leader, with who it was before -----
CREATE TABLE center_leaders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  center_id uuid NOT NULL REFERENCES centers(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  effective_from date NOT NULL,
  effective_to date CHECK (effective_to IS NULL OR effective_to >= effective_from),
  appointed_by uuid REFERENCES users(id)
);
CREATE UNIQUE INDEX ux_center_leader_active ON center_leaders (center_id) WHERE effective_to IS NULL;
INSERT INTO center_leaders (center_id, customer_id, effective_from) SELECT id, leader_customer_id, business_today() FROM centers WHERE leader_customer_id IS NOT NULL;
ALTER TABLE centers DROP COLUMN leader_customer_id;

-- ----- C-22, C-23 CGT and GRT of a group -----
ALTER TABLE groups ALTER COLUMN main_location DROP NOT NULL;
ALTER TABLE groups
  ADD COLUMN cgt_by uuid REFERENCES users(id),
  ADD COLUMN cgt_name text,
  ADD COLUMN cgt_on date,
  ADD COLUMN cgt_time time,
  ADD COLUMN cgt_done_at timestamptz,
  ADD COLUMN cgt_done_by uuid REFERENCES users(id),
  ADD COLUMN grt_by uuid REFERENCES users(id),
  ADD COLUMN grt_on date,
  ADD COLUMN grt_time time,
  ADD COLUMN grt_notes text,
  ADD COLUMN grt_photo_file_id uuid REFERENCES files(id),
  ADD COLUMN grt_done_at timestamptz,
  ADD COLUMN grt_done_by uuid REFERENCES users(id),
  ADD COLUMN before_grt boolean NOT NULL DEFAULT false,
  ADD COLUMN meets_at text NOT NULL DEFAULT 'leader' CHECK (meets_at IN ('leader','member','other')),
  ADD COLUMN meets_customer_id uuid REFERENCES customers(id),
  ADD COLUMN meets_words text,
  ADD COLUMN meets_latitude numeric(9,6),
  ADD COLUMN meets_longitude numeric(9,6),
  ADD COLUMN meets_accuracy_m numeric(8,1),
  ADD COLUMN meets_pinned_at timestamptz,
  ADD COLUMN meets_pinned_by uuid REFERENCES users(id),
  ADD COLUMN meets_no_pin_reason text,
  ADD CHECK (grt_done_at IS NULL OR cgt_done_at IS NOT NULL),
  ADD CHECK (cgt_on IS NULL OR grt_on IS NULL OR grt_on >= cgt_on);
COMMENT ON COLUMN groups.before_grt IS 'The loan was already waiting or running when CGT and GRT came into the app. It is not sent back.';
COMMENT ON COLUMN groups.meets_at IS 'Where the group meets: the house of the leader or of meets_customer_id (their own pin), or another place with its own pin.';
UPDATE groups g SET before_grt = true WHERE EXISTS (SELECT 1 FROM loan_applications a WHERE a.group_id = g.id AND a.status <> 'draft');

CREATE TABLE grt_members (
  group_id uuid NOT NULL REFERENCES groups(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  came boolean NOT NULL DEFAULT false,
  no_pin_reason text,
  updated_by uuid NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, customer_id)
);
CREATE TABLE grt_dates (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id uuid NOT NULL REFERENCES groups(id),
  old_on date NOT NULL, old_time time, new_on date NOT NULL, new_time time,
  reason text NOT NULL,
  changed_by uuid NOT NULL REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_grt_dates_group ON grt_dates (group_id);
CREATE TRIGGER trg_grt_dates_append_only BEFORE UPDATE OR DELETE ON grt_dates FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ----- C-22 one page, saved as it is typed -----
CREATE TABLE sales_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('group','individual','business')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','sent','dropped')),
  data jsonb NOT NULL DEFAULT '{}',
  group_code text UNIQUE,
  group_id uuid UNIQUE REFERENCES groups(id),
  application_id uuid UNIQUE REFERENCES loan_applications(id),
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CHECK ((kind = 'group') = (group_code IS NOT NULL)),
  CHECK (status <> 'sent' OR application_id IS NOT NULL)
);
CREATE INDEX ix_sales_drafts_open ON sales_drafts (updated_at DESC) WHERE status = 'open';
CREATE INDEX ix_sales_drafts_members ON sales_drafts USING gin ((data -> 'members')) WHERE status = 'open';
COMMENT ON TABLE sales_drafts IS 'What was typed in the loan form. "Submit application" makes the group and the applications from it, all at once. One sent back is opened again here.';

-- The form's data of an application or group from before, with what it already has.
CREATE FUNCTION sale_data(p_application uuid, p_group uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'branch_id', coalesce(a.branch_id, g.branch_id), 'center_id', coalesce(g.center_id, a.center_id), 'product_id', a.product_id,
    'agent_id', coalesce(a.agent_id, (SELECT x.agent_id FROM agent_assignments x WHERE x.group_id = g.id AND x.effective_to IS NULL LIMIT 1)),
    'name', g.name, 'created_on', g.formed_on, 'photo_file_id', g.photo_file_id,
    'cgt', CASE WHEN g.cgt_on IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object('user_id', g.cgt_by, 'name', g.cgt_name, 'date', g.cgt_on, 'time', to_char(g.cgt_time, 'HH24:MI'))) END,
    'leader_id', (SELECT gm.customer_id FROM group_leaders l JOIN group_members gm ON gm.id = l.group_member_id WHERE l.group_id = g.id AND l.effective_to IS NULL),
    'business', (SELECT jsonb_strip_nulls(jsonb_build_object('name', b.name, 'business_type', b.business_type, 'business_type_other', b.business_type_other, 'address', b.address)) FROM businesses b WHERE b.id = a.business_id),
    'members', coalesce(
      (SELECT jsonb_agg(jsonb_build_object('customer_id', m.customer_id, 'amount', trim_scale(m.requested_amount)::text, 'times', m.tenure_weeks,
              'purpose', coalesce(p.word, 'Other'), 'purpose_other', CASE WHEN p.word IS NULL THEN m.purpose ELSE '' END) ORDER BY m.member_application_no)
         FROM application_members m
         LEFT JOIN unnest(ARRAY['Business','Tailoring','Animals','Farming','Education','Medical','House repair','Family function']) AS p(word) ON lower(p.word) = lower(m.purpose)
        WHERE m.application_id = a.id AND m.member_status <> 'removed'),
      (SELECT jsonb_agg(jsonb_build_object('customer_id', gm.customer_id, 'amount', '', 'times', NULL, 'purpose', '', 'purpose_other', '') ORDER BY gm.joined_on, gm.id)
         FROM group_members gm WHERE gm.group_id = g.id AND gm.left_on IS NULL), '[]')))
    FROM (SELECT 1) one LEFT JOIN loan_applications a ON a.id = p_application LEFT JOIN groups g ON g.id = coalesce(a.group_id, p_group);
$$;

-- Old drafts, applications sent back, and groups that never got an application open in the new form.
INSERT INTO sales_drafts (kind, data, group_code, group_id, application_id, created_by, created_at, updated_at)
SELECT a.loan_type, sale_data(a.id, NULL), g.group_code, a.group_id, a.id, coalesce(a.created_by, a.agent_id, g.created_by, (SELECT c.created_by FROM customers c JOIN application_members m ON m.customer_id = c.id WHERE m.application_id = a.id LIMIT 1)), a.created_at, a.updated_at
  FROM loan_applications a LEFT JOIN groups g ON g.id = a.group_id
 WHERE a.status IN ('draft','correction_required')
   AND a.id = (SELECT x.id FROM loan_applications x WHERE x.status IN ('draft','correction_required') AND (x.id = a.id OR (a.group_id IS NOT NULL AND x.group_id = a.group_id)) ORDER BY x.created_at DESC LIMIT 1);
INSERT INTO sales_drafts (kind, data, group_code, group_id, created_by, created_at, updated_at)
SELECT 'group', sale_data(NULL, g.id), g.group_code, g.id, g.created_by, g.created_at, g.updated_at
  FROM groups g WHERE g.status <> 'dissolved' AND NOT EXISTS (SELECT 1 FROM loan_applications a WHERE a.group_id = g.id);

-- Where an application is now (C-22, C-25): one place says it for every page.
CREATE VIEW v_application_stage AS
SELECT a.id AS application_id, a.group_id,
       CASE
         WHEN a.status = 'draft' THEN 'unfinished'
         WHEN a.status = 'correction_required' THEN 'sent_back'
         WHEN a.status = 'rejected' THEN 'rejected'
         WHEN a.status = 'approved' THEN
           CASE WHEN EXISTS (SELECT 1 FROM loans l WHERE l.application_id = a.id AND l.status = 'active') THEN 'running'
                WHEN EXISTS (SELECT 1 FROM loans l WHERE l.application_id = a.id AND l.status = 'sanctioned') THEN 'payout'
                ELSE 'closed' END
         WHEN g.id IS NOT NULL AND NOT g.before_grt AND g.cgt_done_at IS NULL THEN 'cgt_planned'
         WHEN g.id IS NOT NULL AND NOT g.before_grt AND g.grt_done_at IS NULL THEN 'grt'
         WHEN a.status IN ('submitted','verification_pending') THEN 'checks'
         ELSE 'approval'
       END AS stage
  FROM loan_applications a LEFT JOIN groups g ON g.id = a.group_id;
CREATE VIEW v_group_stage AS
SELECT g.id AS group_id, a.application_id,
       CASE WHEN g.status = 'dissolved' THEN 'closed' ELSE coalesce(a.stage, 'unfinished') END AS stage
  FROM groups g
  LEFT JOIN LATERAL (SELECT s.application_id, s.stage FROM loan_applications x JOIN v_application_stage s ON s.application_id = x.id
                      WHERE x.group_id = g.id ORDER BY x.created_at DESC, x.id LIMIT 1) a ON true;

-- Where a group meets (C-23): the house of the leader or of another member, with its own pin, or another place.
CREATE VIEW v_group_meeting AS
SELECT g.id AS group_id,
       CASE WHEN g.meets_at = 'other' THEN coalesce(g.meets_words, 'Another place') WHEN c.id IS NOT NULL THEN 'House of ' || c.full_name END AS place,
       CASE WHEN g.meets_at = 'other' THEN g.meets_latitude ELSE h.latitude END AS latitude,
       CASE WHEN g.meets_at = 'other' THEN g.meets_longitude ELSE h.longitude END AS longitude,
       CASE WHEN g.meets_at = 'other' THEN g.meets_accuracy_m ELSE h.accuracy_m END AS accuracy_m,
       CASE WHEN g.meets_at = 'other' THEN g.meets_no_pin_reason ELSE v.no_pin_reason END AS no_pin_reason
  FROM groups g
  LEFT JOIN customers c ON c.id = CASE g.meets_at
       WHEN 'leader' THEN (SELECT gm.customer_id FROM group_leaders l JOIN group_members gm ON gm.id = l.group_member_id WHERE l.group_id = g.id AND l.effective_to IS NULL)
       WHEN 'member' THEN g.meets_customer_id END
  LEFT JOIN house_pins h ON h.customer_id = c.id AND h.is_current
  LEFT JOIN grt_members v ON v.group_id = g.id AND v.customer_id = c.id;

-- Members of a group whose application is on its way or whose loan still runs (C-19, C-20).
CREATE VIEW v_live_members AS
SELECT gm.group_id, g.center_id, gm.customer_id, gm.id AS group_member_id, s.stage
  FROM group_members gm JOIN groups g ON g.id = gm.group_id JOIN v_group_stage s ON s.group_id = g.id
 WHERE gm.left_on IS NULL AND s.stage NOT IN ('unfinished','rejected','closed')
   AND (s.stage NOT IN ('running','payout') OR EXISTS (SELECT 1 FROM loans l WHERE l.application_id = s.application_id AND l.customer_id = gm.customer_id AND l.status IN ('sanctioned','active')));

-- C-19: five members or more, with no upper limit.
DELETE FROM settings WHERE key = 'group_size_limits';
-- C-18: a new group is called GRP-0012. The ones there are keep their ID.
UPDATE number_sequences SET prefix = 'GRP-', pad_length = 4 WHERE scope = 'group';

GRANT SELECT, INSERT, UPDATE ON sales_drafts, center_leaders, grt_members TO newwin_app;
GRANT SELECT, INSERT ON grt_dates TO newwin_app;
GRANT SELECT ON v_application_stage, v_group_stage, v_group_meeting, v_live_members TO newwin_app;
