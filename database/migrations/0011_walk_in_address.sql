-- Decision 0012: the address read from the Aadhaar (and checked by the agent) is kept on the
-- walk-in, shown to the reviewing admin, and becomes the customer's address on registration.
-- It holds address parts only: never an Aadhaar number (the reader removes them, rule 5).
ALTER TABLE walk_ins ADD COLUMN address jsonb
  CHECK (address IS NULL OR (jsonb_typeof(address) = 'object' AND address::text !~ '[0-9]{4}[ ]?[0-9]{4}[ ]?[0-9]{4}'));
COMMENT ON COLUMN walk_ins.address IS 'Address parts as printed on the Aadhaar: door_number, street, area, village, city, district, state, pin_code, landmark.';
