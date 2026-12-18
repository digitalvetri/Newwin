#!/usr/bin/env bash
# Prepares the backup disk ONCE (§34.3): erases it, encrypts it with LUKS, lets the security chip
# (TPM) unlock it at boot, mounts it at /srv/newwin/second-disk and writes the marker file the
# backup service looks for. Prints a recovery key: write it on paper for the named key holders.
#   sudo infra/office-server/prepare-second-disk.sh /dev/sdb --erase-this-disk
set -euo pipefail
die() { printf '[disk] STOPPED: %s\n' "$*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "run as root (sudo)"
DEV=${1:-}; CONFIRM=${2:-}
[[ -b $DEV ]] || die "give the disk device, e.g. /dev/sdb (see lsblk)"
[[ $CONFIRM == --erase-this-disk ]] || die "this erases $DEV; add --erase-this-disk to confirm"
ROOTDEV=$(lsblk -no PKNAME "$(findmnt -no SOURCE /)" 2>/dev/null | tail -1)
lsblk -nso NAME "$(findmnt -no SOURCE /)" | grep -qx "$(basename "$DEV")" && die "$DEV holds the system: refused"
MNT=/srv/newwin/second-disk
NAME=newwin-backup
lsblk "$DEV"
read -r -p "Type the device name again to erase it: " again
[[ $again == "$DEV" ]] || die "not confirmed"
wipefs -a "$DEV"
echo "[disk] choose a long temporary passphrase; the recovery key printed next replaces it"
cryptsetup luksFormat --type luks2 "$DEV"
systemd-cryptenroll "$DEV" --recovery-key
echo "[disk] WRITE THE RECOVERY KEY ABOVE ON PAPER for the named key holders; it is shown once"
systemd-cryptenroll "$DEV" --tpm2-device=auto --tpm2-pcrs=7
systemd-cryptenroll "$DEV" --wipe-slot=password
cryptsetup open "$DEV" "$NAME" --token-only
mkfs.ext4 -L newwin-backup "/dev/mapper/$NAME"
UUID=$(cryptsetup luksUUID "$DEV")
grep -q "^$NAME " /etc/crypttab || echo "$NAME UUID=$UUID none tpm2-device=auto,nofail,x-systemd.device-timeout=30" >>/etc/crypttab
mkdir -p "$MNT"
[[ $MNT == */second-disk ]] || die "the mount point must end in /second-disk (compose.yml)"
grep -q " $MNT " /etc/fstab || echo "/dev/mapper/$NAME $MNT ext4 defaults,nofail,x-systemd.device-timeout=30 0 2" >>/etc/fstab
systemctl daemon-reload
mount "$MNT"
mkdir -p "$MNT/wal" && chown 999:999 "$MNT/wal" && chmod 0700 "$MNT/wal"
printf 'NEW WIN second disk (backups). Prepared %s on %s. Do not remove.\n' "$(date -u +%FT%TZ)" "$(hostname)" >"$MNT/.newwin-second-disk"
[[ -n $ROOTDEV ]] && echo "[disk] system disk: /dev/$ROOTDEV"
echo "[disk] done: $(findmnt -no SOURCE,TARGET,FSTYPE "$MNT"); marker written"
