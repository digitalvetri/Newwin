# Runbook: office computer stolen or lost

The disks are encrypted, but with TPM unlocking a thief who has the **whole computer** may be able
to start it (§34.3 trade-off). Treat it as an incident (`incident.md`) and act within the hour:

1. Cloudflare: delete the tunnel `newwin-office` (its token stops working) and revoke all Access
   sessions (Zero Trust → Access → Revoke).
2. CRM logins: logins live in the database as `user_sessions` rows, so the restore brings them
   back. After the restore, end them all. The app has no "end all sessions" button yet (later.md),
   so the technical lead runs, as the database owner and recorded in the incident log:
   `UPDATE user_sessions SET revoked_at = now() WHERE revoked_at IS NULL;`
   Also replace `secrets/session_key` with a new random value (`openssl rand -hex 32`) and restart
   the api: it voids every signed upload and view link and form token issued before.
3. Google: remove the service account's key (Cloud console → the service account → Keys → delete)
   and make a new one for the restored system. The service account could only add files: the
   backups on Drive cannot have been deleted with it.
4. GitHub: revoke the registry read token used on that computer.
5. Database passwords and the field/index keys: restored from the settings backup, they are the
   same as on the stolen computer. Plan a key rotation (`key-rotation.md`) once the CRM is running.
6. Restore on the spare computer: `restore.md`.
7. Report to the police; the incident lead decides on notifications (§29.5).
