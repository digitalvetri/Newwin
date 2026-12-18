-- Migration 0002: the limited database user the API and worker connect as (§34.3: "API uses a limited
-- database user. It cannot change append-only tables"). The password is set by the migration runner
-- from the app_db_password secret, never stored here.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'newwin_app') THEN
    CREATE ROLE newwin_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END $$;

DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO newwin_app', current_database()); END $$;
GRANT USAGE ON SCHEMA public TO newwin_app;

-- Business rows are closed or deactivated, never deleted (§24.1), so DELETE is not granted at all,
-- except on housekeeping and configuration tables: expired tokens and idempotency keys are purged,
-- role grants and the holiday calendar are replaced as a set (the audit log keeps their history).
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO newwin_app;
GRANT DELETE ON idempotency_keys, auth_tokens, user_roles, holidays TO newwin_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO newwin_app;

-- Append-only tables (§24.1, §24.3 guards): insert and read only. The triggers already refuse
-- UPDATE and DELETE; removing the privilege is a second, independent lock.
REVOKE UPDATE, DELETE ON loan_ledger, payment_allocations, audit_logs, approval_history,
  verification_attempts, disbursement_transactions FROM newwin_app;

-- The permission catalogue is seeded from code by the owner; the API only reads it.
REVOKE INSERT, UPDATE ON permissions FROM newwin_app;
