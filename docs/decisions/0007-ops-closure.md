# 0007. Slice 9: operations, backups and loan closure

Status: accepted (Slice 9 plan, approved). Change request to the spec where noted.

## Loan closure (E2)
- A loan closes **by itself** when a payment leaves nothing owed and no instalment open:
  `status = closed`, `closure_type = 'scheduled'`, `closed_at`; audit `loan.close`; a
  CLOSURE_CERTIFICATE (no-dues certificate) is queued. Early closure and settlement wait for
  Q-35 / Q-47.
- A reversal that leaves money owed again **reopens** the loan (`loan.reopen`) and voids its
  certificates. Generated documents get `voided_at / voided_by / void_reason` (all or none), and a
  trigger keeps a voided document void (migration 0008). The PDF is kept.
- If the certificate template is still a draft, the loan still closes; the certificate is
  `not_generated`, admins are alerted, and the loan page says why (rule 8).

## Application form versions (E5)
- On every submission (first and after a correction) each member's INCOME_GEN_APPLICATION PDF is
  generated with `application_id` and no loan, so earlier versions stay visible. The Tamil
  undertaking is not generated (rule 7).

## Verification validity (Q-54, found while writing E3)
- Setting `verification_validity_days` (`{}` = checks never expire, the default). A daily job marks
  verified checks past `valid_until` as `expired`. Staging uses DUMMY `{"pan":365}`.

## Agent move (E8)
- `POST /assignments` accepts `from_agent_id`: the leaving agent's center assignments end in the
  same transaction, so a move needs no SQL.

## Backups (§34.4)
- One `backup` image (Ubuntu 24.04: `postgresql-client-16`, age, rclone, jq, curl). Debian's
  postgres image was not used because the image must build where only Ubuntu mirrors are reachable;
  the client tools are the same major version as the database.
- Nightly `pg_basebackup` (tar, with WAL), change log every minute (PostgreSQL archives at least
  every 5 minutes), files hourly, settings when they change. Every copy is `age`-encrypted to two
  public keys and copied with `rclone copy --immutable` (never sync).
- **Change to the spec's Compose file:** the database and backup services bind the second disk's
  **parent** folder with `rslave` propagation, and the archive command copies only while the
  disk's marker is there. Reason, found in the rehearsal: a container keeps its own copy of a bind
  mount, so with the spec's `${SECOND_DISK}/wal:/wal` a removed disk was not seen and the archive
  did not resume when the disk came back. Now: disk out → CRM keeps running, WAL waits on the
  encrypted system disk, alert "second disk missing"; disk back → archive resumes by itself.
  `SECOND_DISK` must end in `/second-disk`.
- `pg_hba.conf` is mounted so that only `newwin_backup` may replicate. `newwin_backup` can read
  four columns of `files` and list the archive status folder; nothing else.
- The change-log alarm counts finished segments still waiting (`.ready`) for 15 minutes, so an
  idle database raises no false alarm.
- Each restore starts a new timeline; recovery keeps archiving so the history file reaches the
  off-site copy and later restores never reuse a timeline number (found in the rehearsal).
- Heartbeats: Healthchecks.io (`system` every 5 min, `change-log`, `nightly`, `ups`), UptimeRobot on
  `/api/v1/healthz` (the only path Cloudflare Access lets through without a login).

## Office computer
- TPM unlocking with a locked room (§34.3 [R]). The system disk uses clevis (Ubuntu 24.04 unlocks
  the root disk in the initramfs, where systemd-cryptenroll tokens are not read); the second disk
  uses `systemd-cryptenroll` through `/etc/crypttab`.
- No inbound port. SSH answers only Docker's networks; administrators reach it through the tunnel
  behind Cloudflare Access.
- Releases: CI pushes versioned images to private GHCR on a `vX.Y.Z` tag; the office pulls with a
  read-only token. `release.sh` refuses during collection hours, checks the backup and takes a
  fresh full backup, migrates, restarts, smoke-tests and rolls back on failure.
