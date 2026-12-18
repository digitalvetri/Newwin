# Office computer: set-up and Slice 9 gate (§34.3 to §34.5)

The steps are in order. Each one ends with **"Send back"**: paste that output so it can be checked
before you go to the next step. Never paste a private key, password, token or service account
file. Public keys and URLs are fine where the step asks for them.

Who does what: **you** (or the company's administrator) do everything on Google, Cloudflare, the
monitors and the office computer. The repository holds only the scripts and the instructions.

| Step | Where | Result |
|---|---|---|
| 1 | Google Workspace | Shared Drive for backups, service account that can add files and not delete them |
| 2 | Two named people | Two age public keys (the private keys never leave them) |
| 3 | Cloudflare | Tunnel, the CRM's address, Access policy; only the health address is public |
| 4 | Healthchecks.io, UptimeRobot | Four heartbeat URLs and one uptime check |
| 5 | Office computer | Ubuntu, encryption, set-up script, second disk, CRM running |
| 6 | Office computer | Gate tests: internet unplugged, backup stopped, second disk removed, power cut, port scan |
| 7 | A second computer | Full restore from Google Drive only, reconciliation clean |
| 8 | Company officer | Launch checklist (`docs/launch-checklist.md`) signed |

---

## Step 1. Google Shared Drive and service account (§34.4 "Google Drive set-up")

Needs a Google Workspace account. A free Gmail account cannot hold a Shared Drive: tell me if that
is the case and we choose another off-site storage.

1. **Google Cloud console** (console.cloud.google.com), signed in as the company's Workspace admin:
   1. Create a project, e.g. `newwin-backups`.
   2. APIs and Services → Library → enable **Google Drive API**.
   3. IAM and Admin → Service accounts → Create: name `newwin-backup`. No project roles.
   4. Open it → Keys → Add key → JSON. A file downloads. **This file is a secret.** Keep it on a
      USB stick for step 5 and for the restore (step 7); do not email it or put it in chat.
2. **Google Drive** (drive.google.com) → Shared drives → New: `NEW WIN backups`.
   1. Manage members → add the service account's email (`newwin-backup@….iam.gserviceaccount.com`)
      as **Contributor** (adds and edits files; cannot delete or move them out).
   2. Add the person who will delete old backups (an administrator) as **Manager**.
   3. Shared drive settings: turn **off** "Allow people outside … to access files" and
      "Allow people who aren't shared drive members to access files".
3. Copy the Shared Drive's id: open it; the address ends in `/drive/folders/<ID>`.

**Send back:** the Shared Drive id, a screenshot of Manage members (roles visible), a screenshot of
the Shared drive settings, and the service account's email address.

## Step 2. Two backup keys (§34.4 "Encryption")

Two named people (for example the owner and the accounts head) each make a key on **their own**
computer. On Windows use WSL or download `age` from github.com/FiloSottile/age/releases.

```bash
age-keygen -o newwin-backup-key.txt
```

It prints `Public key: age1…`. The file `newwin-backup-key.txt` is the **private key**:

- keep it on two USB sticks in two places (e.g. office safe and home), and on paper;
- never on the office computer, never on Google Drive, never in email or chat;
- if both people lose their keys, every backup is unreadable.

**Send back:** the two **public** keys (`age1…`) and the name of each holder.

## Step 3. Cloudflare tunnel and Access (§29, Q-78, Q-79)

Needs the domain in the company's Cloudflare account and the lawyer's answer on Q-79 before real use.

1. Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared → name `newwin-office`.
   Copy the **token** from the install command (the long string after `--token`). It is a secret:
   it goes into `infra/docker/secrets/tunnel_token` on the office computer in step 5.
2. Public hostnames of the tunnel:
   - `crm.<domain>` → Service `HTTP` → `proxy:80`
   - `ssh.<domain>` → Service `SSH` → `host.docker.internal:22`
3. Zero Trust → Access → Applications → Add → Self-hosted:
   - App 1 `NEW WIN CRM`, domain `crm.<domain>`, policy **Allow** for the staff emails (or a
     one-time PIN to their emails). Session 24 h.
   - App 2 `NEW WIN health`, domain `crm.<domain>`, path `api/v1/healthz`, policy **Bypass**,
     include **Everyone**. Only this path is public, so the outside monitor can reach it.
   - App 3 `NEW WIN SSH`, domain `ssh.<domain>`, policy **Allow** for the named administrators only.
4. Note the `cloudflared` version shown in the tunnel page (e.g. `2025.11.1`): it goes into
   `CLOUDFLARED_TAG`.

**Send back:** screenshots of the tunnel's Public hostnames and of the three Access applications
with their policies (no token).

## Step 4. Outside monitors (§34.5)

1. **Healthchecks.io** (free plan), project `NEW WIN`. Create four checks; for each, set the
   period and grace, and add your email and phone (SMS/WhatsApp/Telegram) as integrations:

   | Check | Period | Grace | Goes into |
   |---|---|---|---|
   | `system` | 5 minutes | 10 minutes | `HEARTBEAT_URL` |
   | `change-log` | 1 minute | 15 minutes | `HEARTBEAT_WAL_URL` |
   | `nightly` | 1 day | 2 hours | `HEARTBEAT_NIGHTLY_URL` |
   | `ups` | 1 day | 1 day | `HEARTBEAT_UPS_URL` |

   Each check has a ping URL like `https://hc-ping.com/<uuid>`. "Down" alerts come when pings stop
   (computer off, internet down) or when the office sends `/fail` (a problem it found itself).
2. **UptimeRobot** (free plan): HTTP(s) monitor on `https://crm.<domain>/api/v1/healthz`,
   every 5 minutes, keyword `"ok"`, alerts to the same people.

**Send back:** the four ping URLs (they are not secret, but they let anyone send a ping: share
them only with me), and a screenshot of the UptimeRobot monitor.

## Step 5. The office computer

### 5.1 BIOS (before installing)

- Restore on AC power loss: **Power On**.
- TPM 2.0 (fTPM / PTT): **Enabled**. Secure Boot: **Enabled**.
- Boot from USB once to install; then the system disk first.

### 5.2 Install Ubuntu Server 24.04 LTS

- Storage: the SSD → "Use an entire disk" → **Set up this disk as an LVM group** → **Encrypt the
  LVM group with LUKS**. Choose a long passphrase; write it on paper for the key holders.
  Leave the second disk alone.
- Profile: a named administrator account (not `admin`). Install OpenSSH server; import the
  administrators' SSH public keys from GitHub or paste them.
- Network: the wired port with DHCP (or the address your network uses). The mobile-data modem in
  router (HiLink) mode appears as a second wired interface later.

### 5.3 Repository and set-up script

```bash
sudo mkdir -p /opt/newwin && sudo chown "$USER" /opt/newwin
git clone https://github.com/digitalvetri/Newwin.git /opt/newwin && cd /opt/newwin
git checkout v1.0.0   # the release tag you are installing
sudo infra/office-server/setup.sh
sudo infra/office-server/tpm-unlock-system-disk.sh
```

### 5.4 Second disk (erases it)

```bash
lsblk                      # find the second disk, e.g. /dev/sdb (NOT the system disk)
sudo infra/office-server/prepare-second-disk.sh /dev/sdb --erase-this-disk
```

It prints a **recovery key** once: write it on paper for the key holders.

### 5.5 Settings, secrets and images

```bash
cd /opt/newwin/infra/docker
sudo nano .env            # fill every FILL: TAG, CLOUDFLARED_TAG, AGE_PUBLIC_KEYS (both, comma-separated),
                          # DRIVE_SHARED_DRIVE_ID, the four HEARTBEAT_* URLs; RELEASE_BLOCKED_HOURS e.g. 07-19
sudo cp /media/<usb>/<service-account>.json secrets/drive_service_account
sudo nano secrets/tunnel_token          # paste the tunnel token, one line
sudo chmod 0644 secrets/*
# Registry: a read-only token (GitHub → Settings → Developer settings → classic token with read:packages only)
echo '<token>' | sudo docker login ghcr.io -u <github-user> --password-stdin
sudo docker compose --env-file .env -f compose.yml --profile release pull
sudo docker compose --env-file .env -f compose.yml up -d db
sudo docker compose --env-file .env -f compose.yml --profile release run --rm migrate migrate
sudo systemctl start newwin.service
sudo infra/office-server/smoke-test.sh
```

The first admin account and the templates are set up as in the admin guide (Slice 1 and Slice 4).

### 5.6 Internet failover

```bash
ip -br link                                   # e.g. enp3s0 (wired) and enx0c5b8f279a64 (mobile modem)
sudo nano /etc/newwin/netwatch.env            # WIRED_IF=… and MOBILE_IF=…
sudo systemctl enable --now newwin-netwatch.timer
```

In the netplan file (`/etc/netplan/*.yaml`) give the modem a higher metric:
`dhcp4-overrides: { route-metric: 600 }` under it, then `sudo netplan apply`.

**Send back:** the full output of `sudo infra/office-server/office-status.sh`, and of
`sudo infra/office-server/smoke-test.sh`.

## Step 6. Gate tests on the office computer

Do these outside collection hours. Note the time of each; send the alert you received
(screenshot of the email/SMS) and the output asked for.

| Test | Do | Expected | Send back |
|---|---|---|---|
| 6.1 Drive copies | wait 10 minutes after step 5 | `base/`, `wal/`, `files/`, `config/` folders in the Shared Drive, every file ends in `.age` | screenshot of each folder; `sudo docker compose --env-file .env -f compose.yml logs --since 1h backup \| tail -30` |
| 6.2 Internet unplugged | unplug the wired cable **and** switch off the modem for 15 minutes | Healthchecks `system` and UptimeRobot alert; after reconnecting, both recover | both alerts and recoveries; `journalctl -t newwin-netwatch --since -1h` |
| 6.3 Failover | unplug only the wired cable for 5 minutes | the CRM stays reachable over mobile data | `ip -4 route show default` during the test; `journalctl -t newwin-netwatch --since -1h` |
| 6.4 Backup stopped | `sudo docker compose --env-file .env -f compose.yml stop backup` for 20 minutes, then `start backup` | Healthchecks `system` and `change-log` alert | the alerts |
| 6.5 Second disk missing | `sudo umount -l /srv/newwin/second-disk` (or unplug it) for 10 minutes; then plug in, `sudo mount /srv/newwin/second-disk` | `system` check goes down with "second disk missing" | the alert; `sudo docker compose … exec backup backup-run check` before and after |
| 6.6 Power cut | pull the UPS plug from the wall; wait until the computer shuts down; plug back in | UPS alert on battery; the computer starts **by itself**, unlocks the disks with the TPM, the CRM comes back without anyone typing | the UPS alert; `last -x \| head`; `journalctl -b -1 -t newwin-ups`; `office-status.sh` after it is back |
| 6.7 Port scan | from **outside** the office (a phone hotspot laptop, or an online scanner) run `nmap -Pn -p- <office public IP>` | no open port | the full nmap output |

The office public IP: `curl -s https://ifconfig.me` on the office computer.

## Step 7. Full restore on a second computer, from Google Drive only

Any computer with Ubuntu 24.04 (a spare or a laptop), **not connected to the office**. Follow
`docs/runbooks/restore.md` "Quarterly restore test". The office computer keeps running: the test
computer never starts the tunnel.

**Send back:** the whole output of `restore.sh`, and of `smoke-test.sh` on the test computer.

## Step 8. Launch checklist

The named company officer goes through `docs/launch-checklist.md` and signs or marks each item
blocked. Send back a scan of the signed page.
