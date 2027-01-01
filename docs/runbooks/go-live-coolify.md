# Runbook: go live on Coolify (decision 0025)

The Coolify app that runs the test site becomes the live site. Do the parts in order. Nobody enters a
real customer before part 5 is signed.

## 1. Before the day

| Needed | Who |
|---|---|
| The filled "details needed" form, and New Win's written agreement to use a rented server | New Win |
| Two named people who each hold one private key | New Win |
| A Google **Shared Drive**, and a service account that may add files to it | DigitalVetri with New Win |
| An account at an outside monitor that gives an `https://` address and sends an alarm when it goes quiet | DigitalVetri |
| The web address (domain) | New Win |
| About 2.5 GB of free memory and 10 GB of free disk on the server | DigitalVetri |

Each key holder makes a key on their own computer with `age-keygen -o newwin-backup-key.txt`, keeps the
file on a USB stick in a safe place, and sends only the line that starts with `age1`. If both private
keys are lost, no backup can ever be opened.

## 2. Switch the app

1. Take a last copy of the test site's database, as before every change.
2. Coolify → the app → Environment Variables. Add:

   | Name | Value |
   |---|---|
   | `AGE_PUBLIC_KEYS` | the two `age1...` keys with a comma between |
   | `BACKUP_REMOTE` | `drive:newwin-backups` |
   | `DRIVE_SHARED_DRIVE_ID` | the Shared Drive's id |
   | `DRIVE_SERVICE_ACCOUNT_B64` | the service account file as one line: `base64 < file.json \| tr -d '\n'` |
   | `HEARTBEAT_URL` | the monitor's address |

3. General → Docker Compose Location → `/infra/coolify/docker-compose.live.yml` → Save → Deploy.
4. If a value is missing or wrong, the deploy stops, and the log of `init` says which one.
5. The deploy finishes, and the site shows an error page. That is right: the API waits for part 3.

The live site starts with empty storage. The test site's data stays in its old storage.
**To go back to the test site:** set the location to `/infra/coolify/docker-compose.yml` and Deploy.

## 3. New Win's settings and the first Admin

Coolify → the app → Terminal → `console`. List the settings, then confirm each one from the signed form:

```bash
node_modules/.bin/tsx src/cli.ts setting list
```

```bash
node_modules/.bin/tsx src/cli.ts setting set session_admin_idle_minutes 30 --by "Name" --reason "New Win form, date" --confirm
```

The API starts only when these are confirmed: `session_admin_idle_minutes`,
`session_admin_absolute_hours`, `session_agent_absolute_hours`, `hierarchy_model`,
`duplicate_name_similarity`, `consent_notice_versions`. Never confirm a value that New Win has not
decided. The app stores only the **version** of each consent notice. The approved wording itself, in
Tamil and English, is read to the customer from New Win's own paper.

Then make the first Admin. The token is shown once and works for 72 hours; give it to that person only:

```bash
node_modules/.bin/tsx src/cli.ts create-admin --name "Full Name" --phone 9XXXXXXXXX
```

Then load the papers:

```bash
node_modules/.bin/tsx src/cli.ts templates
```

Within about a minute the site opens by itself. The Admin sets a password at `/reset-password`, then
fills in the company details, branches, products and staff.

## 4. Check

- Coolify shows `db`, `api`, `worker`, `pdf`, `scan`, `backup` and `proxy` healthy. The first start of
  `scan` takes some minutes; until then uploads wait as "being checked".
- Terminal → `backup` → `backup-run base`, then `backup-run check`. The second prints nothing when all is well.
- The Shared Drive has the folders `base`, `wal` and `config`, and files ending in `.age`.
- Stop `backup` for 20 minutes: the monitor's alarm must arrive. Start it again.
- **Restore test from the real Google Drive**, on another computer, with one holder's key
  ([restore.md](restore.md), "Quarterly restore test"). The rehearsal on GitHub uses a local folder and
  does not count.
- The server's other sites still answer, and its memory and swap are not full.

## 5. Open

Connect the domain, sign [the launch checklist](../launch-checklist.md), then enter the first real
customer. Save the Git commit that is live: a restore needs the same version.

## Bring it back after a loss

Everything except the last minutes comes back: the database, uploads and keys. On the server that runs
Coolify (or a new one with the app set up as in part 2, but **not deployed**):

1. Press **Stop** in Coolify. Two copies must never take payments at once.
2. If a damaged database is still there, copy it first and check the copy's size. Only then remove the
   old one. `<id>` is the app's id in its Coolify address:

   ```bash
   docker volume create newwin_damaged_db && docker run --rm -v <id>_live-db:/from:ro -v newwin_damaged_db:/to postgres:16.6 cp -a /from/. /to/
   ```

   ```bash
   docker run --rm -v <id>_live-db:/from:ro -v newwin_damaged_db:/to:ro postgres:16.6 du -s /from /to
   ```

   ```bash
   docker volume rm <id>_live-db
   ```

3. Get this repository at the commit that was live, and run, with one holder's private key:

   ```bash
   DRIVE_SHARED_DRIVE_ID=<drive id> infra/coolify/restore-to-coolify.sh --app <id> --old-site-stopped --source drive:newwin-backups --drive-sa <service account file> --identity <key file>
   ```

   It restores away from the site, checks the money records, and only then fills the app's storage. It
   stops with the reason at the first problem. Add `--target-time "2027-01-18 10:00:00+05:30"` to stop
   just before a mistake.
4. Press **Deploy**. Compare the last receipts with the staff's phones and paper books, and enter again
   any payment made after the "last completed transaction" that the script printed.
5. Delete the private key and the service account file from the server.
