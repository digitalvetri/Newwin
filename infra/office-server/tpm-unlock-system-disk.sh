#!/usr/bin/env bash
# Lets the security chip (TPM) unlock the encrypted system disk at boot, so the CRM comes back by
# itself after a power cut (§34.3, decision: TPM with a locked room). Ubuntu 24.04 unlocks the
# system disk in the initramfs with cryptsetup, so this uses clevis (Ubuntu's packages), bound to
# PCR 7 (Secure Boot state). The passphrase typed at installation keeps working as a fallback:
# write it on paper for the named key holders.
#   sudo infra/office-server/tpm-unlock-system-disk.sh
set -euo pipefail
die() { printf '[tpm] STOPPED: %s\n' "$*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "run as root (sudo)"
[[ -e /dev/tpmrm0 ]] || die "no TPM found: turn on TPM 2.0 (fTPM/PTT) in the BIOS"
DEV=$(lsblk -lpno NAME,FSTYPE | awk '$2=="crypto_LUKS"{print $1}' | while read -r d; do
  lsblk -lno MOUNTPOINT "$d" | grep -qx / && echo "$d"; done | head -1)
[[ -n $DEV ]] || die "the system disk is not a LUKS disk"
apt-get install -y -q clevis clevis-luks clevis-tpm2 clevis-initramfs
if clevis luks list -d "$DEV" 2>/dev/null | grep -q tpm2; then
  echo "[tpm] $DEV is already bound to the TPM"
else
  echo "[tpm] binding $DEV to the TPM; type the disk passphrase when asked"
  clevis luks bind -d "$DEV" tpm2 '{"pcr_ids":"7"}'
fi
update-initramfs -u -k all
clevis luks list -d "$DEV"
echo "[tpm] done. Test: sudo reboot, and the computer must start without the passphrase"
