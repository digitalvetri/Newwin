#!/usr/bin/env bash
# Prints the office computer's state for the Slice 9 gate and the monthly check. Run as root and
# paste the whole output back: it prints no secret (key files are named, never shown).
#   sudo infra/office-server/office-status.sh
set -uo pipefail
cd "$(dirname "$0")/../docker"
h() { printf '\n===== %s\n' "$*"; }
h "computer"; hostnamectl | grep -E "Static hostname|Operating System|Kernel"; uptime; who -b
h "clock (receipts depend on it)"; timedatectl | grep -E "Local time|synchronized|NTP service"; chronyc tracking 2>/dev/null | grep -E "Reference|System time"
h "disks: both encrypted"; lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS
h "system disk unlocks with the TPM"; for d in $(lsblk -lpno NAME,FSTYPE | awk '$2=="crypto_LUKS"{print $1}'); do echo "$d:"; clevis luks list -d "$d" 2>/dev/null; cryptsetup luksDump "$d" | grep -A2 -E "^Tokens:" ; done
h "second disk and marker"; findmnt /srv/newwin/second-disk || echo "NOT MOUNTED"; ls -l /srv/newwin/second-disk/.newwin-second-disk 2>&1; df -h /srv/newwin/second-disk /srv/newwin/files 2>&1
h "firewall"; ufw status verbose
h "listening sockets (nothing should listen outside 127.0.0.1 except SSH, which the firewall keeps to Docker's networks)"; ss -tulpnH | awk '{print $1, $5, $7}' | sort -u
h "SSH settings"; sshd -T 2>/dev/null | grep -E "^(permitrootlogin|passwordauthentication|pubkeyauthentication) "
h "automatic security updates"; cat /etc/apt/apt.conf.d/20auto-upgrades; grep -h Automatic-Reboot /etc/apt/apt.conf.d/52newwin-upgrades; systemctl is-enabled unattended-upgrades
h "start at boot"; systemctl is-enabled docker newwin.service; findmnt -o TARGET,PROPAGATION / /srv/newwin/second-disk
h "UPS"; upsc office@localhost 2>&1 | grep -E "^(ups.status|battery.charge|battery.runtime|device.model|ups.mfr):" || echo "UPS not answering"
h "internet failover"; systemctl is-active newwin-netwatch.timer; ip -4 route show default; journalctl -t newwin-netwatch --since "-1 day" --no-pager | tail -5
h "CRM containers"; docker compose --env-file .env -f compose.yml ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'
h "published ports (must be none)"; docker ps --format '{{.Names}} {{.Ports}}' | awk 'NF>1' | grep -E '0\.0\.0\.0|\[::\]' || echo "none"
h "backup service"; docker compose --env-file .env -f compose.yml exec -T backup backup-run check && echo "backup checks pass"; docker compose --env-file .env -f compose.yml logs --since 24h backup 2>/dev/null | grep -E '"level":"(error|warn)"|full backup' | tail -8
h "secrets present (names only)"; ls -l secrets | awk 'NR>1{print $1, $NF, ($5>0?"set":"EMPTY")}'
h ".env values still to fill"; grep -oE '^[A-Z_]+=FILL' .env .env.app || echo "none"
