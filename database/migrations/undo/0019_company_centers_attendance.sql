-- Undo of 0019. Attendance, the new company details and center places are lost; everything older stays.
ALTER TABLE holidays DROP COLUMN created_by;
DROP TABLE attendance_rules, attendance_days;
UPDATE agent_assignments a SET effective_to = NULL FROM agent_assignments m, customers c
 WHERE m.reason = '0019: moved from the customers to the center' AND m.effective_to IS NULL AND c.center_id = m.center_id AND a.customer_id = c.id AND a.agent_id = m.agent_id AND a.effective_to = m.effective_from;
DELETE FROM agent_assignments WHERE reason IN ('0019: moved from the customers to the center','0019: kept with the person who registered the customer') AND effective_to IS NULL;
DELETE FROM number_sequences WHERE scope = 'center';
ALTER TABLE centers DROP COLUMN created_by, DROP COLUMN leader_customer_id, DROP COLUMN location_by, DROP COLUMN location_at, DROP COLUMN location_address, DROP COLUMN location_accuracy_m, DROP COLUMN first_meeting_on;
DROP INDEX ux_centers_name, ux_branches_code, ux_branches_name;
UPDATE branches SET city = name WHERE city IS NULL;
ALTER TABLE branches ALTER COLUMN city SET NOT NULL;
ALTER TABLE organizations
  DROP COLUMN registration_no, DROP COLUMN registered_on, DROP COLUMN rbi_registered_on, DROP COLUMN rbi_file_id, DROP COLUMN tn_mle_registered_on, DROP COLUMN tn_mle_file_id,
  DROP COLUMN other_licence_name, DROP COLUMN other_licence_no, DROP COLUMN other_licence_valid_until, DROP COLUMN other_licence_file_id, DROP COLUMN registered_address, DROP COLUMN office_address,
  DROP COLUMN phone, DROP COLUMN whatsapp, DROP COLUMN email, DROP COLUMN website, DROP COLUMN grievance_name, DROP COLUMN grievance_phone, DROP COLUMN grievance_email, DROP COLUMN gst_no,
  DROP COLUMN pan_no, DROP COLUMN receipt_note, DROP COLUMN payment_qr_file_id, DROP COLUMN filled_in_at;
ALTER TABLE organizations DROP CONSTRAINT organizations_entity_type_check;
UPDATE organizations SET entity_type = 'other' WHERE entity_type IN ('company','proprietorship');
ALTER TABLE organizations ADD CONSTRAINT organizations_entity_type_check CHECK (entity_type IN ('unconfirmed','nbfc_mfi','nbfc_other','section_8','trust','society','partnership','other'));
