# Runbook: release and rollback (§34.2)

1. Pull request, review, CI green (`Typecheck, lint and tests`, `Docker Compose stack`, which also
   runs the backup and restore rehearsal).
2. Merge, then tag on `main`: `git tag v1.2.0 && git push origin v1.2.0`. The `Release` workflow
   runs every check again and pushes six images to `ghcr.io/digitalvetri/newwin/<image>:v1.2.0`.
3. Staging (a DigitalVetri computer, DUMMY data only) installs it the same way; the company's
   tester signs off.
4. On the office computer, outside collection hours (`RELEASE_BLOCKED_HOURS` in `.env`):

   ```bash
   cd /opt/newwin && sudo git fetch --tags && sudo git checkout v1.2.0
   sudo infra/office-server/release.sh v1.2.0
   ```

   It refuses if the backup check fails, takes a fresh full backup, pulls the images, runs the
   migration, restarts, and runs the smoke test. If the smoke test fails it starts the previous
   version again by itself.
5. A person logs in and opens one page per module (Dashboard, Customers, Groups, Applications,
   Loans, Collections, Reports, Templates, Settings), and checks one receipt PDF opens.
6. To go back by hand: `sudo infra/office-server/release.sh --rollback`. Migrations are written so
   the older version still works (§34.2 step 6); a migration is never undone by hand.

Nobody edits code or data by hand on the office computer.

**Registry login on the office computer:** a GitHub classic token with only `read:packages`,
from an account that can read the packages; `docker login ghcr.io`. Renew it before it expires
(GitHub shows the date) and record the date in the maintenance log.
