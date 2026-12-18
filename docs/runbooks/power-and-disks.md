# Runbook: power cut, UPS, disks (§34.3)

## Power cut
- The UPS keeps the computer on; NUT sends **UPS on battery** to the outside monitor (`ups` check).
- On low battery NUT shuts the computer down cleanly. When power returns the BIOS starts it, the
  TPM unlocks both disks, `newwin.service` starts the CRM. Nobody needs to type anything.
- If it does not come back within 10 minutes of power returning: check the BIOS setting "Restore
  on AC power loss", then whether it waits for the disk passphrase (TPM changed, e.g. after a BIOS
  update or Secure Boot change): type the passphrase from the paper, then re-bind with
  `sudo infra/office-server/tpm-unlock-system-disk.sh` (clevis) and, for the second disk,
  `sudo systemd-cryptenroll /dev/<disk> --wipe-slot=tpm2 --tpm2-device=auto --tpm2-pcrs=7`.
- Test it every quarter (§34.6): pull the UPS plug, watch it shut down and come back.

## Second disk missing or failing
- Alert: `system` heartbeat fails with "second disk missing or not writable".
- The CRM keeps running. PostgreSQL keeps the change log on the encrypted system disk and copies
  it the moment the disk is back (its copy command checks the disk's marker first). Off-site copies
  stop until then, so act the same day.
- Loose cable: put it back, then `sudo mount /srv/newwin/second-disk`. The backup check passes
  again within 5 minutes; nothing needs restarting.
- Dead disk: fit a new one and run `prepare-second-disk.sh` (erases the new disk only), then take
  a full backup: `sudo docker compose --env-file .env -f compose.yml exec backup backup-run base`.
- Watch the system disk's free space while the second disk is out: `df -h /`.

## Disk health
`sudo smartctl -H /dev/sda` (package `smartmontools`) monthly; replace a disk that reports
reallocated sectors or a failed self-test.
