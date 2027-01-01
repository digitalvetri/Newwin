# Runbook: full restore (§34.4)

Use when the office computer is dead, stolen, or its database is damaged, and for the quarterly
restore test. Target: one working day with a spare computer ready (Q-69).

The live site on Coolify has its own steps: [go-live-coolify.md](go-live-coolify.md), "Bring it back".

You need: a computer with Ubuntu 24.04 and Docker; this repository at the release tag that was
running (`TAG` in the settings backup, or the latest release); **one** named person's age private
key (USB stick); for Drive, the service account file (USB stick) and the Shared Drive id.

## Real restore

1. **Stop the old system first.** Cloudflare → Zero Trust → Networks → Tunnels → `newwin-office` →
   delete its connector or revoke the token, so two copies never take payments at once. If the old
   computer still runs, `sudo systemctl stop newwin` on it.
2. Prepare the spare computer: README steps 5.1 to 5.4 (BIOS, Ubuntu, `setup.sh`, second disk).
   Do **not** fill `.env` or `secrets/` by hand: the restore puts back the backed-up ones.
3. Log in to the registry (README 5.5, the read-only token). `restore.sh` runs the backup image
   of the release you name in `BACKUP_IMAGE` (step 5) and pulls it if needed.
4. If a damaged database is still on this computer, move it aside (never delete it):
   `sudo docker volume create newwin_db_data_damaged_<date>`, then
   `sudo docker run --rm -v newwin_db_data:/from -v newwin_db_data_damaged_<date>:/to alpine cp -a /from/. /to/`,
   check the copy's size, then `sudo docker volume rm newwin_db_data`.
5. Run the restore (it refuses while NEW WIN containers run, or without `--old-office-stopped`):

   ```bash
   cd /opt/newwin
   export DRIVE_SHARED_DRIVE_ID=<id> BACKUP_IMAGE=ghcr.io/digitalvetri/newwin/backup:<tag>
   sudo -E infra/office-server/restore.sh --source drive:newwin-backups \
     --drive-sa /media/<usb>/<service-account>.json --identity /media/<usb>/newwin-backup-key.txt \
     --old-office-stopped --env-file .env
   ```

   With the second disk of the old computer instead of Drive (faster, about 5 minutes of loss):
   mount it read-only and use `--source /mnt/old-second-disk/enc`.
   To stop at a moment (for example just before a mistake): `--target-time "2026-12-18 10:00:00+05:30"`.
6. It prints the change-log replay (`redo done`, `last completed transaction`), restored files,
   reconciliation, health and row counts, and stops with the reason at the first problem.
7. Compare the last receipts with agents' phones and paper receipt books (§34.4 step 8). Payments
   collected after `last completed transaction` are entered again from the receipts, with the
   receipt number in the remarks.
8. Take the USB stick with the private key out and give it back to its holder.
9. Start the backup service and take a first full backup on the new timeline:
   `sudo docker compose --env-file .env -f compose.yml up -d backup && sudo docker compose --env-file .env -f compose.yml exec backup backup-run base`.
10. Start the tunnel with a **new** token (Cloudflare → the tunnel → refresh token, put it in
    `secrets/tunnel_token`): `sudo docker compose --env-file .env -f compose.yml up -d tunnel`.
    Check from a phone: `https://crm.<domain>` logs in.
11. Run `sudo infra/office-server/smoke-test.sh` and `office-status.sh`; record what happened
    (time lost, payments re-entered) in `docs/incidents/` or the company's register.

## Quarterly restore test (§34.6), also the Slice 9 gate item

On a second computer that is **not** the office computer and never gets the tunnel token:

1. Ubuntu 24.04, then `sudo apt-get install -y docker.io docker-compose-v2 git`, clone the
   repository at the running tag into `/opt/newwin`, and log in to the registry.
2. Make the folders the settings expect: `sudo mkdir -p /srv/newwin/second-disk/wal /srv/newwin/files/files`.
3. Run step 5 above with `--source drive:newwin-backups` (Drive only: no USB copy of the database).
4. Keep the output. It must end with `RESTORE COMPLETE`, reconciliation `"findings":0` and
   `file records without their file: 0`.
5. Wipe the test computer afterwards: `sudo docker compose --env-file .env -f compose.yml down -v`,
   `sudo rm -rf /opt/newwin/infra/docker/secrets /opt/newwin/infra/docker/.env* /srv/newwin`.

The development rehearsal (`infra/office-server/rehearse-restore.sh`, also in CI) uses DUMMY keys
and a local folder labelled DRIVE STAND-IN. It tests the scripts; it does not count as this test.

## Notes

- Each restore starts a new database timeline (2, 3, …). The history file is archived and copied
  off-site, so a later restore never reuses a number.
- Files uploaded within the last hour before a total loss may be missing; the restore prints how
  many records have no file, and the nightly check keeps listing them.
