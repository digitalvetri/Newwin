#!/usr/bin/env bash
# Prepares the office computer (§34.3) after Ubuntu Server 24.04 LTS is installed with full-disk
# encryption. Run as root from the repository checkout at the released tag:
#   sudo infra/office-server/setup.sh
# Safe to run again: each step checks what is already there. It never touches the second disk's
# data (prepare-second-disk.sh does that, once) and never prints or stores a private key.
# What it does:
#   1. packages: Docker Engine and Compose (Ubuntu's own packages, updated with the system),
#      unattended security updates, chrony (clock), ufw, NUT (UPS), tpm2-tools, age, jq, curl;
#   2. automatic security updates, with a reboot at 03:30 when one is needed (the CRM comes back by itself);
#   3. firewall: nothing comes in; SSH answers only Docker's networks (the Cloudflare tunnel);
#   4. SSH: keys only, no root login, no passwords;
#   5. newwin.service starts the CRM at boot;
#   6. UPS: shuts the computer down cleanly on low battery and sends the on-battery alert;
#   7. internet failover watch: wired first, mobile data when the wired line stops answering;
#   8. folders and the Compose .env files from the examples (values marked FILL are left to you).
set -euo pipefail

say() { printf '[setup] %s\n' "$*"; }
die() { printf '[setup] STOPPED: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run as root (sudo)"
# shellcheck source=/dev/null
. /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 ]] || die "expected Ubuntu Server 24.04 LTS, found $PRETTY_NAME"
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
DOCKER_DIR=$REPO/infra/docker
SECOND=/srv/newwin/second-disk
FILES=/srv/newwin/files

lsblk -o NAME,TYPE,FSTYPE | grep -q crypto_LUKS || die "no LUKS-encrypted disk found: reinstall Ubuntu with 'Encrypt the LVM group with LUKS' (README step 2)"

# ---------- 1. packages ----------
say "installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q docker.io docker-compose-v2 unattended-upgrades chrony ufw nut tpm2-tools age jq curl cryptsetup openssh-server
systemctl enable --now docker chrony ssh

# ---------- 2. security updates ----------
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
cat >/etc/apt/apt.conf.d/52newwin-upgrades <<'EOF'
// NEW WIN (§34.3): security updates install by themselves; a needed reboot happens at night.
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "03:30";
EOF
say "automatic security updates on, reboot when needed at 03:30"

# ---------- 3. firewall ----------
ufw --force reset >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
# Docker's bridge networks only: the tunnel container reaches SSH as host.docker.internal.
ufw allow from 172.16.0.0/12 to any port 22 proto tcp comment 'SSH from the Cloudflare tunnel container only' >/dev/null
ufw --force enable >/dev/null
say "firewall: incoming denied except SSH from Docker networks"

# ---------- 4. SSH ----------
cat >/etc/ssh/sshd_config.d/50-newwin.conf <<'EOF'
# NEW WIN: named administrators with SSH keys only (§34.3), reached through Cloudflare Access.
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
EOF
sshd -t && systemctl reload ssh
say "SSH: keys only"

# ---------- 5. disks, Docker ordering, start at boot ----------
mkdir -p "$SECOND" "$FILES/files"
chmod 0750 "$FILES" && chown 1000:1000 "$FILES/files"
if ! mountpoint -q "$SECOND"; then
  say "WARNING: the second disk is not mounted at $SECOND yet: run prepare-second-disk.sh (README step 5.4)"
fi
# The CRM runs without the second disk: the change log then waits on the encrypted system disk
# and the backup service alerts "second disk missing" (compose.yml, db and backup).
cat >/etc/systemd/system/newwin.service <<EOF
[Unit]
Description=NEW WIN CRM (Docker Compose)
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=$DOCKER_DIR
ExecStart=/usr/bin/docker compose --env-file .env -f compose.yml up -d --remove-orphans
ExecStop=/usr/bin/docker compose --env-file .env -f compose.yml stop
TimeoutStartSec=600

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable newwin.service >/dev/null
say "newwin.service enabled: the CRM starts at boot"

# ---------- 6. UPS ----------
install -m 0755 "$HERE/ups-notify" /usr/local/sbin/newwin-ups-notify
if [[ ! -f /etc/nut/upsd.users ]] || ! grep -q newwin-upsmon /etc/nut/upsd.users; then
  pw=$(openssl rand -hex 16) # local to this computer: upsmon talks to upsd on localhost only
  cat >/etc/nut/nut.conf <<'EOF'
MODE=standalone
EOF
  cat >/etc/nut/ups.conf <<'EOF'
[office]
  driver = usbhid-ups
  port = auto
  desc = "NEW WIN office UPS"
EOF
  cat >/etc/nut/upsd.conf <<'EOF'
LISTEN 127.0.0.1 3493
EOF
  cat >/etc/nut/upsd.users <<EOF
[newwin-upsmon]
  password = $pw
  upsmon primary
EOF
  cat >/etc/nut/upsmon.conf <<EOF
MONITOR office@localhost 1 newwin-upsmon $pw primary
MINSUPPLIES 1
SHUTDOWNCMD "/sbin/shutdown -h +0"
NOTIFYCMD /usr/local/sbin/newwin-ups-notify
NOTIFYFLAG ONBATT SYSLOG+EXEC
NOTIFYFLAG ONLINE SYSLOG+EXEC
NOTIFYFLAG LOWBATT SYSLOG+EXEC
NOTIFYFLAG COMMBAD SYSLOG+EXEC
NOTIFYFLAG SHUTDOWN SYSLOG+EXEC
EOF
  chmod 0640 /etc/nut/upsd.users /etc/nut/upsmon.conf
  chgrp nut /etc/nut/upsd.users /etc/nut/upsmon.conf
fi
systemctl enable nut-server nut-monitor >/dev/null 2>&1 || true
systemctl restart nut-driver-enumerator nut-server nut-monitor 2>/dev/null || say "WARNING: NUT did not start: is the UPS USB cable connected? (upsc office@localhost)"

# ---------- 7. internet failover ----------
install -m 0755 "$HERE/netwatch" /usr/local/sbin/newwin-netwatch
cat >/etc/systemd/system/newwin-netwatch.service <<'EOF'
[Unit]
Description=NEW WIN internet failover check (wired first, mobile data second)
[Service]
Type=oneshot
EnvironmentFile=-/etc/newwin/netwatch.env
ExecStart=/usr/local/sbin/newwin-netwatch
EOF
cat >/etc/systemd/system/newwin-netwatch.timer <<'EOF'
[Unit]
Description=Run the NEW WIN internet failover check every 30 seconds
[Timer]
OnBootSec=60
OnUnitActiveSec=30
AccuracySec=5
[Install]
WantedBy=timers.target
EOF
mkdir -p /etc/newwin
[[ -f /etc/newwin/netwatch.env ]] || cat >/etc/newwin/netwatch.env <<'EOF'
# Interface names from "ip -br link" (README step 7). FILL both before enabling the timer.
WIRED_IF=FILL
MOBILE_IF=FILL
EOF
systemctl daemon-reload
if grep -q FILL /etc/newwin/netwatch.env; then
  say "WARNING: fill /etc/newwin/netwatch.env, then: systemctl enable --now newwin-netwatch.timer"
else
  systemctl enable --now newwin-netwatch.timer >/dev/null
  say "internet failover watch on"
fi

# ---------- 8. Compose settings ----------
cd "$DOCKER_DIR"
[[ -f .env ]] || { cp production.env.example .env; say "created infra/docker/.env from the example: fill every FILL"; }
[[ -f .env.app ]] || { cp app.production.env.example .env.app; say "created infra/docker/.env.app from the example"; }
chmod 0600 .env .env.app
mkdir -p secrets && chmod 0700 secrets
for s in db_owner_password app_db_password backup_db_password; do
  [[ -s secrets/$s ]] || { (umask 077; openssl rand -hex 24 >"secrets/$s"); say "created secrets/$s"; }
done
for s in field_key index_key session_key; do
  [[ -s secrets/$s ]] || { (umask 077; openssl rand -hex 32 >"secrets/$s"); say "created secrets/$s"; }
done
for s in drive_service_account tunnel_token; do
  [[ -s secrets/$s ]] || say "secrets/$s is still missing: copy it in (README steps 9 and 10)"
done
# Containers read secrets as their own users (postgres 999, node 1000); the folder stays root-only.
chmod 0644 secrets/* 2>/dev/null || true

if grep -q FILL .env; then
  say "NOT STARTED: infra/docker/.env still has FILL values: $(grep -oE '^[A-Z_]+=FILL' .env | cut -d= -f1 | paste -sd' ')"
fi
say "done. Check with: sudo infra/office-server/office-status.sh"
