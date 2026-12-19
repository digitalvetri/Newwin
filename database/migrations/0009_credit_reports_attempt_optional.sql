-- Credit reports used to require a verification_attempt_id back when the full verifications
-- module existed. That module was removed; credit pulls now happen directly from the customer
-- profile. Drop the FK + NOT NULL + unique on that column so pulls can be stored standalone.

ALTER TABLE credit_reports DROP CONSTRAINT credit_reports_verification_attempt_id_fkey;
ALTER TABLE credit_reports DROP CONSTRAINT credit_reports_verification_attempt_id_key;
ALTER TABLE credit_reports ALTER COLUMN verification_attempt_id DROP NOT NULL;
