#!/usr/bin/env bash
# Delete a Character Kit creative packages VM and its persistent disk, after you type the VM's name. Nothing on the disk survives.
#
#   bash crusoe/delete-vm.sh <vm name> [disk name]       the disk defaults to <vm name>-workspace
#   KEEP_DISK=1 bash crusoe/delete-vm.sh <vm name>       delete the VM, keep the disk (it still bills)
#
# There is no flag that skips the typed confirmation, on purpose: it needs a person at a terminal. Order: the VM is
# deleted first, then, once Crusoe no longer lists it, the disk. Crusoe's docs do not say whether deleting a VM
# also deletes an attached persistent disk (docs.crusoecloud.com, managing VMs, read 2026-10-18), so this script
# checks and deletes the disk itself when it is still there. It fails closed: when the CLI cannot list VMs or disks,
# it stops with exit 3 and deletes nothing; an error is never read as "nothing to delete".
set -Eeuo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=crusoe-cli.sh
. "$HERE/crusoe-cli.sh"

NAME="${1:-}"
DISK="${2:-$NAME-workspace}"
fp_valid_name "$NAME" || fp_die "usage: bash crusoe/delete-vm.sh <vm name> [disk name]"
fp_valid_name "$DISK" || fp_die "the disk name must be letters, digits, _ and - only"
fp_need_crusoe

FP_DIE_CODE=3
vm=0; disk=0
case "$(fp_vm_status "$NAME")" in
  present) vm=1 ;; absent) ;; *) fp_die "the crusoe CLI could not list your VMs, so nothing was deleted. Check crusoe compute vms list, then run this again." ;;
esac
if [ "${KEEP_DISK:-0}" != 1 ]; then
  case "$(fp_disk_status "$DISK")" in
    present) disk=1 ;; absent) ;; *) fp_die "the crusoe CLI could not list your disks, so nothing was deleted. Check crusoe storage disks list, then run this again." ;;
  esac
fi
FP_DIE_CODE=2
if [ "$vm" = 0 ] && [ "$disk" = 0 ]; then echo "Nothing to delete: Crusoe lists no VM $NAME and no disk $DISK in your project."; exit 0; fi

echo "This deletes, in your Crusoe project:"
[ "$vm" = 1 ] && echo "  the VM    $NAME"
[ "$disk" = 1 ] && echo "  the disk  $DISK, and every model, output and setting on it"
[ "${KEEP_DISK:-0}" = 1 ] && echo "  (KEEP_DISK=1: the disk $DISK is kept, and it keeps billing)"
echo "Nothing deleted can be recovered."
[ -t 0 ] || fp_die "the confirmation needs a terminal: run this yourself, in a terminal"
printf 'Type the VM name (%s) to delete: ' "$NAME"
read -r answer
if [ "$answer" != "$NAME" ]; then echo "Not deleted."; exit 1; fi

if [ "$vm" = 1 ]; then
  echo "deleting the VM $NAME"
  crusoe compute vms delete "$NAME" --yes </dev/null
  waited=0
  while [ "$(fp_vm_status "$NAME")" != absent ]; do        # an error is not "gone": keep asking
    [ "$waited" -ge 600 ] && fp_die "Crusoe still lists $NAME (or cannot list VMs) after 10 minutes. Check the console, then run this again."
    sleep 10; waited=$((waited + 10))
  done
fi
if [ "$disk" = 1 ]; then
  if [ "$(fp_disk_status "$DISK")" != absent ]; then
    echo "deleting the disk $DISK"
    crusoe storage disks delete "$DISK"          # attached to your terminal, in case the CLI asks its own question
  fi
  if [ "$(fp_disk_status "$DISK")" != absent ]; then fp_die "Crusoe still lists the disk $DISK (or cannot list disks). Check the console (Storage, Disks)."; fi
fi
[ "$vm" = 1 ] && echo "Deleted the VM $NAME."
[ "$disk" = 1 ] && echo "Deleted the disk $DISK."
if [ "${KEEP_DISK:-0}" = 1 ]; then echo "The disk $DISK is kept, and Crusoe bills it until you delete it."; fi
exit 0
