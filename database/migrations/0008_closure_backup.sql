-- Migration 0008 (Slice 9): loan closure certificate voiding (§18.7) and the backup user (§34.4).
-- Adds; changes nothing in 0001 to 0007. Change request recorded in docs/decisions/0007-ops-closure.md.

-- ===== A generated document can be voided, keeping its number and file =====
-- Used when a reversal reopens a closed loan: the no-dues certificate stops being valid. The row
-- keeps its status (queued, ready or failed) so rendering is untouched; voided_at marks it void.
ALTER TABLE generated_documents
  ADD COLUMN voided_at timestamptz,
  ADD COLUMN voided_by uuid REFERENCES users(id),
  ADD COLUMN void_reason text,
  ADD CONSTRAINT ck_gendoc_void CHECK ((voided_at IS NULL) = (void_reason IS NULL) AND (voided_at IS NULL) = (voided_by IS NULL));
COMMENT ON COLUMN generated_documents.voided_at IS 'Set when the document stopped being valid (closure certificate after a reopening). Never cleared.';

-- A voided document is never made valid again (rule 3 in spirit: the history is kept).
CREATE FUNCTION forbid_unvoid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL AND (NEW.voided_at IS DISTINCT FROM OLD.voided_at OR NEW.void_reason IS DISTINCT FROM OLD.void_reason) THEN
    RAISE EXCEPTION 'generated_documents: a voided document stays void';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_gendoc_stays_void BEFORE UPDATE ON generated_documents FOR EACH ROW EXECUTE FUNCTION forbid_unvoid();

-- At most one valid closure certificate per loan closure: one not voided per loan.
CREATE INDEX ix_gendoc_loan_valid ON generated_documents (loan_id) WHERE voided_at IS NULL;

-- ===== The backup user (§34.4) =====
-- pg_basebackup needs REPLICATION. It also reads the files table, only to list records whose file
-- is missing on disk (§34.4 "The nightly job lists records with missing files"). Nothing else.
-- Its password is set by the migration runner from the backup_db_password secret.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'newwin_backup') THEN
    CREATE ROLE newwin_backup LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO newwin_backup', current_database()); END $$;
GRANT USAGE ON SCHEMA public TO newwin_backup;
GRANT SELECT (id, storage_key, deleted_at, created_at) ON files TO newwin_backup;
-- The age check reads which change-log segments are finished but not yet copied (the ".ready"
-- files), and nothing else of the server's folders.
GRANT EXECUTE ON FUNCTION pg_ls_archive_statusdir() TO newwin_backup;
