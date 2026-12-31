-- Undo of 0022. What was typed in an unfinished form, the CGT and GRT of groups, and each member's own number of payments
-- and purpose are lost; groups, applications, loans, payments and balances stay as they are.
DROP VIEW v_live_members;
DROP VIEW v_group_meeting;
DROP VIEW v_group_stage;
DROP VIEW v_application_stage;
DROP TABLE sales_drafts;
DROP FUNCTION sale_data(uuid, uuid);
DROP TABLE grt_dates;
DROP TABLE grt_members;
ALTER TABLE groups
  DROP COLUMN cgt_by, DROP COLUMN cgt_name, DROP COLUMN cgt_on, DROP COLUMN cgt_time, DROP COLUMN cgt_done_at, DROP COLUMN cgt_done_by,
  DROP COLUMN grt_by, DROP COLUMN grt_on, DROP COLUMN grt_time, DROP COLUMN grt_notes, DROP COLUMN grt_photo_file_id, DROP COLUMN grt_done_at, DROP COLUMN grt_done_by,
  DROP COLUMN before_grt, DROP COLUMN meets_at, DROP COLUMN meets_customer_id, DROP COLUMN meets_words, DROP COLUMN meets_latitude, DROP COLUMN meets_longitude,
  DROP COLUMN meets_accuracy_m, DROP COLUMN meets_pinned_at, DROP COLUMN meets_pinned_by, DROP COLUMN meets_no_pin_reason;
UPDATE groups g SET main_location = coalesce((SELECT coalesce(c.meeting_place, c.name) FROM centers c WHERE c.id = g.center_id), g.name) WHERE main_location IS NULL;
ALTER TABLE groups ALTER COLUMN main_location SET NOT NULL;
ALTER TABLE centers ADD COLUMN leader_customer_id uuid REFERENCES customers(id);
COMMENT ON COLUMN centers.leader_customer_id IS 'The center leader: one member for the whole center (C-20).';
UPDATE centers c SET leader_customer_id = l.customer_id FROM center_leaders l WHERE l.center_id = c.id AND l.effective_to IS NULL;
DROP TABLE center_leaders;
ALTER TABLE application_members DROP COLUMN tenure_weeks, DROP COLUMN purpose, DROP COLUMN sanctioned_tenure_weeks;
UPDATE number_sequences SET prefix = 'NWG-', pad_length = 6 WHERE scope = 'group';
